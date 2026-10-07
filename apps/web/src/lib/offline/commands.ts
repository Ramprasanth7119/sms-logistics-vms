import { DOCUMENT_TYPE_LABELS, type SyncCommand, type SyncEntity } from "@vms/contracts";
import type { Snapshot } from "./model";

/** A REST write that can also be made offline, as a sync command. */
export interface CommandRequest {
  command: SyncCommand;
  entity: SyncEntity;
  entityId: string;
  /** Changes with the same key are sent one at a time, in order. */
  chainKey: string;
  payload: Record<string, unknown>;
}

const UUID = "[0-9a-f-]{36}";
const ROUTES: { method: string; pattern: RegExp; build: (id: string, body: Record<string, unknown>) => CommandRequest }[] = [
  {
    method: "PATCH",
    pattern: new RegExp(`^/vehicles/(${UUID})$`),
    build: (id, body) => ({ command: "vehicle.update", entity: "vehicle", entityId: id, chainKey: id, payload: body }),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/vehicles/(${UUID})/driver$`),
    build: (id, body) => ({ command: "vehicle.assignDriver", entity: "vehicle", entityId: id, chainKey: id, payload: body }),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/vehicles/(${UUID})/driver/end$`),
    build: (id, body) => ({ command: "vehicle.unassignDriver", entity: "vehicle", entityId: id, chainKey: id, payload: body }),
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^/drivers/(${UUID})$`),
    build: (id, body) => ({ command: "driver.update", entity: "driver", entityId: id, chainKey: id, payload: body }),
  },
  {
    method: "POST",
    pattern: /^\/documents$/,
    build: (_, { id, ...payload }) => {
      const docId = typeof id === "string" ? id : crypto.randomUUID();
      return { command: "document.create", entity: "document", entityId: docId, chainKey: docId, payload };
    },
  },
  {
    method: "PATCH",
    pattern: new RegExp(`^/documents/(${UUID})$`),
    build: (id, body) => ({ command: "document.update", entity: "document", entityId: id, chainKey: id, payload: body }),
  },
  {
    method: "POST",
    pattern: new RegExp(`^/documents/(${UUID})/renew$`),
    build: (id, { newId, ...rest }) => ({
      command: "document.renew",
      entity: "document",
      entityId: typeof newId === "string" ? newId : crypto.randomUUID(),
      chainKey: id,
      payload: { ...rest, documentId: id },
    }),
  },
];

/** The sync command for a REST write, or null when the write needs the server (create vehicle, invite user…). */
export function toCommand(method: string, path: string, body: unknown): CommandRequest | null {
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const match = r.pattern.exec(path);
    if (match) return r.build(match[1] ?? "", { ...((body as Record<string, unknown> | undefined) ?? {}) });
  }
  return null;
}

/** Human description for the Sync Center, e.g. "Edit vehicle TN01AB1234". */
export function describe(c: CommandRequest, s: Snapshot): string {
  const vehicle = () => s.vehicle.get(c.entityId)?.registrationNumber ?? "vehicle";
  const driver = (id: string) => s.driver.get(id)?.name ?? "driver";
  const doc = (id: string) => {
    const d = s.document.get(id);
    return d ? `${DOCUMENT_TYPE_LABELS[d.docType] ?? d.docType} · ${d.ownerLabel}` : "document";
  };
  switch (c.command) {
    case "vehicle.update":
      return `Edit vehicle ${vehicle()}`;
    case "vehicle.assignDriver":
      return `Assign ${driver(String(c.payload.driverId))} to ${vehicle()}`;
    case "vehicle.unassignDriver":
      return `End driver assignment on ${vehicle()}`;
    case "driver.update":
      return `Edit driver ${driver(c.entityId)}`;
    case "document.create": {
      const type = DOCUMENT_TYPE_LABELS[String(c.payload.docType)] ?? "document";
      const owner = c.payload.ownerType === "vehicle" ? s.vehicle.get(String(c.payload.ownerId))?.registrationNumber : s.driver.get(String(c.payload.ownerId))?.name;
      return `Add ${type}${owner ? ` · ${owner}` : ""}`;
    }
    case "document.update":
      return `Edit ${doc(c.entityId)}`;
    case "document.renew":
      return `Renew ${doc(String(c.payload.documentId))}`;
  }
}
