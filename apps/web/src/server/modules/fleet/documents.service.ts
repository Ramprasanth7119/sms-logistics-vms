import "server-only";
import {
  type ComplianceSummary,
  type DocumentInput,
  type DocumentItem,
  type DocumentListQuery,
  type DocumentOwnerType,
  type DocumentUpdate,
  type Page,
  REQUIRED_DOCUMENTS,
  type RenewDocumentRequest,
} from "@vms/contracts";
import { daysBetween, documentExpiryStatus, EXPIRING_SOON_DAYS, uuidv7 } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import { auditService } from "../../core/audit";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { eventsService } from "../../core/events";
import { type Doc, col, isUniqueViolation, sys, tx } from "../../core/mongo";
import { assertVersion, bumpVersion, changes, definedOnly, found } from "../../core/query";
import { addDays, tenantSettings } from "../../core/tenant-settings";
import type { VendorRow } from "../master-data/collections";
import type { AssignmentRow, DocumentRow, DriverRow, VehicleRow } from "./collections";

// Port of apps/api/src/modules/fleet/documents.service.ts.
//
// documents_current_uq (is_current = 1 AND deleted_at IS NULL AND doc_type <> 'other') is a partial
// unique index on the `currentUnique` flag, which every write below keeps in step with those fields.

const NOTHING: Filter<Document> = { _id: { $exists: false } };
const DUPLICATE_CURRENT = "This record already has a current document of this type. Renew it instead.";

/** The documents_current_uq predicate for a document's state. */
function currentUnique(doc: { isCurrent: number; deletedAt: Date | null; docType: string }): boolean {
  return doc.isCurrent === 1 && doc.deletedAt === null && doc.docType !== "other";
}

/**
 * Vehicle, driver and vendor documents with versioned renewals. The current version of each
 * document type is the one used for compliance; renewals keep the previous versions as history.
 */
export class DocumentsService {
  async list(actor: AuthContext, query: DocumentListQuery & { limit: number }): Promise<Page<DocumentItem>> {
    const settings = await tenantSettings();
    const filters: Filter<Document>[] = [{ deletedAt: null }];
    if (!query.includeHistory) filters.push({ isCurrent: 1 });
    if (query.ownerType) filters.push({ ownerType: query.ownerType });
    if (query.ownerId) filters.push({ ownerId: query.ownerId });
    if (query.docType) filters.push({ docType: query.docType });
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
    // Range operators never match null (like SQL comparisons with NULL).
    switch (query.expiry) {
      case "expired":
        filters.push({ expiresOn: { $lt: settings.today } });
        break;
      case "expiring_soon":
        filters.push({ expiresOn: { $gte: settings.today, $lte: soon } });
        break;
      case "valid":
        filters.push({ expiresOn: { $gt: soon } });
        break;
      case "no_expiry":
        filters.push({ expiresOn: null });
        break;
    }
    if (actor.scope === "self") filters.push(await this.selfOwnerFilter(actor));
    if (query.cursor) {
      // Keyset pagination over (expires_on asc nulls last, id).
      const [exp, cid = ""] = query.cursor.split("|");
      filters.push(
        (exp
          ? { $or: [{ expiresOn: { $gt: exp } }, { expiresOn: exp, _id: { $gt: cid } }, { expiresOn: null }] }
          : { expiresOn: null, _id: { $gt: cid } }) as Filter<Document>,
      );
    }

    // MongoDB sorts null first: sort on a computed "has no expiry" key to get NULLS LAST.
    const rows = await col<DocumentRow>("documents").aggregate<DocumentRow>([
      { $match: { $and: filters } },
      { $addFields: { _noExpiry: { $cond: [{ $eq: [{ $ifNull: ["$expiresOn", null] }, null] }, 1, 0] } } },
      { $sort: { _noExpiry: 1, expiresOn: 1, _id: 1 } },
      { $limit: query.limit + 1 },
      { $project: { _noExpiry: 0 } },
    ]);
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: await this.enrich(page, settings.today),
      nextCursor: rows.length > query.limit && last ? `${last.expiresOn ?? ""}|${last.id}` : null,
    };
  }

  /** Offline clients choose the id, so that edits made offline can refer to the new document. */
  async create(actor: AuthContext, { id = uuidv7(), ...input }: DocumentInput): Promise<DocumentItem> {
    await tx(async () => {
      const vendorId = await this.resolveOwner(input.ownerType, input.ownerId);
      if (input.fileId) await this.assertFile(input.fileId, input.ownerType, input.ownerId);
      const unique = currentUnique({ isCurrent: 1, deletedAt: null, docType: input.docType });
      // The primary key and documents_current_uq apply to the whole tenant. A duplicate-key error would
      // abort the MongoDB transaction, so check first; the catch stays as a race guard.
      const clash = await sys<DocumentRow>("documents").findOne(
        {
          $or: [
            { _id: id },
            ...(unique ? [{ tenantId: actor.tenantId!, ownerType: input.ownerType, ownerId: input.ownerId, docType: input.docType, currentUnique: true }] : []),
          ],
        },
        { projection: { _id: 1 } },
      );
      if (clash) throw Errors.conflict(DUPLICATE_CURRENT);
      try {
        await col("documents").insertOne({
          id,
          tenantId: actor.tenantId!,
          vendorId,
          ownerType: input.ownerType,
          ownerId: input.ownerId,
          docType: input.docType,
          number: input.number ?? null,
          issuedOn: input.issuedOn ?? null,
          expiresOn: input.expiresOn ?? null,
          issuingAuthority: input.issuingAuthority ?? null,
          fileId: input.fileId ?? null,
          notes: input.notes ?? null,
          isCurrent: 1,
          currentUnique: unique,
          deletedAt: null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(DUPLICATE_CURRENT);
        throw err;
      }
      await this.syncDriverLicence(actor, input.ownerType, input.ownerId, input.docType, input);
      await auditService.record({ action: "document.created", entityType: "document", entityId: id, after: input });
      await eventsService.emit({
        type: "document.uploaded",
        aggregateType: input.ownerType,
        aggregateId: input.ownerId,
        vendorId,
        payload: { documentId: id, docType: input.docType, expiresOn: input.expiresOn ?? null },
      });
    });
    return this.get(actor, id);
  }

  /** Correct a typo in the current version (no new version). */
  async update(actor: AuthContext, id: string, input: DocumentUpdate): Promise<DocumentItem> {
    const { version, ...fields } = input;
    await tx(async () => {
      const current = await this.lock(id);
      assertVersion(current, version);
      if (!current.isCurrent) throw Errors.conflict("Only the current version of a document can be edited.");
      if (fields.fileId) await this.assertFile(fields.fileId, current.ownerType as DocumentOwnerType, current.ownerId);
      const patch = definedOnly(fields);
      await col("documents").updateOne(
        { _id: id },
        { $set: { ...patch, currentUnique: currentUnique(current), updatedBy: actor.userId }, $inc: bumpVersion },
      );
      await this.syncDriverLicence(actor, current.ownerType as DocumentOwnerType, current.ownerId, current.docType, fields);
      await auditService.record({ action: "document.updated", entityType: "document", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return this.get(actor, id);
  }

  /** Replace the current version with a renewed document; the old version stays as history. */
  async renew(actor: AuthContext, id: string, input: RenewDocumentRequest): Promise<DocumentItem> {
    const newId = input.newId ?? uuidv7();
    await tx(async () => {
      const current = await this.lock(id);
      assertVersion(current, input.version);
      if (!current.isCurrent) throw Errors.conflict("This document was already renewed.");
      if (input.fileId) await this.assertFile(input.fileId, current.ownerType as DocumentOwnerType, current.ownerId);
      // isCurrent = 0 is logged as a delete by the sync log.
      await col("documents").updateOne({ _id: id }, { $set: { isCurrent: 0, currentUnique: false, updatedBy: actor.userId }, $inc: bumpVersion });
      await col("documents").insertOne({
        id: newId,
        tenantId: actor.tenantId!,
        vendorId: current.vendorId,
        ownerType: current.ownerType,
        ownerId: current.ownerId,
        docType: current.docType,
        number: input.number ?? current.number,
        issuedOn: input.issuedOn ?? null,
        expiresOn: input.expiresOn ?? null,
        issuingAuthority: input.issuingAuthority ?? current.issuingAuthority,
        fileId: input.fileId ?? null,
        notes: input.notes ?? null,
        supersedesId: id,
        isCurrent: 1,
        currentUnique: currentUnique({ isCurrent: 1, deletedAt: null, docType: current.docType }),
        deletedAt: null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.syncDriverLicence(actor, current.ownerType as DocumentOwnerType, current.ownerId, current.docType, input);
      const payload = { documentId: newId, previousId: id, docType: current.docType, expiresOn: input.expiresOn ?? null };
      await auditService.record({ action: "document.renewed", entityType: "document", entityId: newId, before: { expiresOn: current.expiresOn }, after: payload });
      await eventsService.emit({ type: "document.renewed", aggregateType: current.ownerType, aggregateId: current.ownerId, vendorId: current.vendorId, payload });
    });
    return this.get(actor, newId);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await tx(async () => {
      const current = await this.lock(id);
      await col("documents").updateOne({ _id: id }, { $set: { deletedAt: new Date(), currentUnique: false, updatedBy: actor.userId }, $inc: bumpVersion });
      // Restore the previous version as current, if there was one.
      if (current.isCurrent && current.supersedesId) {
        await col("documents").updateOne(
          { _id: current.supersedesId, deletedAt: null },
          { $set: { isCurrent: 1, currentUnique: currentUnique({ isCurrent: 1, deletedAt: null, docType: current.docType }) } },
        );
      }
      await auditService.record({ action: "document.deleted", entityType: "document", entityId: id, before: { docType: current.docType, ownerId: current.ownerId } });
    });
  }

  async get(actor: AuthContext, id: string): Promise<DocumentItem> {
    return found((await this.loadMany(actor, [id], { includeHistory: true }))[0], "Document");
  }

  /** The given documents that the caller can see (missing ids are omitted). */
  async loadMany(actor: AuthContext, ids: string[], options: { includeHistory?: boolean } = {}): Promise<DocumentItem[]> {
    if (!ids.length) return [];
    const settings = await tenantSettings();
    const filters: Document[] = [{ _id: { $in: ids } }, { deletedAt: null }];
    if (!options.includeHistory) filters.push({ isCurrent: 1 });
    if (actor.scope === "self") filters.push(await this.selfOwnerFilter(actor));
    return this.enrich(await col<DocumentRow>("documents").find({ $and: filters } as Filter<DocumentRow>).toArray(), settings.today);
  }

  /**
   * Compliance across the fleet: each active vehicle/driver is counted once, in its worst state.
   * Vehicles: required documents (RC, insurance, PUC, fitness). Drivers: the licence on the driver record.
   */
  async compliance(): Promise<ComplianceSummary> {
    const settings = await tenantSettings();
    const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
    const required = REQUIRED_DOCUMENTS.vehicle ?? [];

    const active = (await col("vehicles").distinct("_id", { deletedAt: null, lifecycleStatus: "active" })) as string[];
    const docs = active.length
      ? await col<DocumentRow>("documents")
          .find(
            { ownerType: "vehicle", ownerId: { $in: active }, isCurrent: 1, deletedAt: null },
            { projection: { ownerId: 1, docType: 1, expiresOn: 1 } },
          )
          .toArray()
      : [];
    const byVehicle = new Map<string, DocumentRow[]>();
    for (const d of docs) byVehicle.set(d.ownerId, [...(byVehicle.get(d.ownerId) ?? []), d]);
    const vehicleCounts = new Map<string, number>();
    for (const vehicleId of active) {
      const own = byVehicle.get(vehicleId) ?? [];
      const present = new Set(own.filter((d) => required.includes(d.docType)).map((d) => d.docType));
      const state = own.some((d) => d.expiresOn !== null && d.expiresOn < settings.today)
        ? "expired"
        : present.size < required.length
          ? "missing"
          : own.some((d) => d.expiresOn !== null && d.expiresOn <= soon)
            ? "expiring"
            : "valid";
      vehicleCounts.set(state, (vehicleCounts.get(state) ?? 0) + 1);
    }

    const driverRows = await col("drivers").aggregate<{ _id: string; n: number }>([
      { $match: { deletedAt: null, status: { $ne: "inactive" } } },
      {
        $group: {
          _id: {
            $switch: {
              branches: [
                { case: { $lt: ["$licenseExpiry", settings.today] }, then: "expired" },
                { case: { $lte: ["$licenseExpiry", soon] }, then: "expiring" },
              ],
              default: "valid",
            },
          },
          n: { $sum: 1 },
        },
      },
    ]);
    const pick = (rows: { state: string; n: number }[]) => ({
      valid: rows.find((r) => r.state === "valid")?.n ?? 0,
      expiringSoon: rows.find((r) => r.state === "expiring")?.n ?? 0,
      expired: rows.find((r) => r.state === "expired")?.n ?? 0,
      missing: rows.find((r) => r.state === "missing")?.n ?? 0,
    });
    return {
      vehicles: pick([...vehicleCounts].map(([state, n]) => ({ state, n }))),
      drivers: pick(driverRows.map((r) => ({ state: r._id, n: r.n }))),
    };
  }

  // ── internals ──

  /** SELECT … FOR UPDATE: inside tx() the read joins the transaction. */
  private async lock(id: string): Promise<DocumentRow> {
    return found(await col<DocumentRow>("documents").findOne({ _id: id, deletedAt: null }), "Document");
  }

  /** The owner must exist and be visible; returns the vendor that scopes the document. */
  private async resolveOwner(ownerType: DocumentOwnerType, ownerId: string): Promise<string | null> {
    switch (ownerType) {
      case "vehicle":
        return found(await col<VehicleRow>("vehicles").findOne({ _id: ownerId, deletedAt: null }, { projection: { vendorId: 1 } }), "Vehicle").vendorId;
      case "driver":
        return found(await col<DriverRow>("drivers").findOne({ _id: ownerId, deletedAt: null }, { projection: { vendorId: 1 } }), "Driver").vendorId;
      case "vendor":
        return found(await col<VendorRow>("vendors").findOne({ _id: ownerId, deletedAt: null }, { projection: { _id: 1 } }), "Vendor")._id;
    }
  }

  /** Attachments must be uploaded files belonging to the same owner. */
  private async assertFile(fileId: string, ownerType: string, ownerId: string): Promise<void> {
    const file = await col<Doc>("files").findOne({ _id: fileId, deletedAt: null });
    if (!file || file.ownerType !== ownerType || file.ownerId !== ownerId) {
      throw Errors.validation([{ path: "fileId", message: "Attach a file uploaded for this record" }]);
    }
    if (file.status !== "uploaded") throw Errors.validation([{ path: "fileId", message: "The file upload has not completed" }]);
  }

  /** A renewed driving licence updates the licence number and expiry on the driver record. */
  private async syncDriverLicence(
    actor: AuthContext,
    ownerType: DocumentOwnerType,
    ownerId: string,
    docType: string,
    doc: { number?: string | null; expiresOn?: string | null },
  ): Promise<void> {
    if (ownerType !== "driver" || docType !== "licence") return;
    const patch = definedOnly({ licenseExpiry: doc.expiresOn ?? undefined, licenseNumber: doc.number?.replace(/[\s-]/g, "").toUpperCase() ?? undefined });
    if (!Object.keys(patch).length) return;
    await col("drivers").updateOne({ _id: ownerId }, { $set: { ...patch, updatedBy: actor.userId }, $inc: bumpVersion });
  }

  /** Drivers see only their own documents and those of the vehicle they currently drive. */
  private async selfOwnerFilter(actor: AuthContext): Promise<Filter<Document>> {
    const me = await col<DriverRow>("drivers").findOne({ userId: actor.userId }, { projection: { _id: 1 } });
    if (!me) return NOTHING;
    const vehicle = await col<AssignmentRow>("vehicle_driver_assignments").findOne({ driverId: me._id, endsAt: null }, { projection: { vehicleId: 1 } });
    return {
      $or: [{ ownerType: "driver", ownerId: me._id }, ...(vehicle ? [{ ownerType: "vehicle", ownerId: vehicle.vehicleId }] : [])],
    };
  }

  private async enrich(rows: DocumentRow[], today: string): Promise<DocumentItem[]> {
    if (!rows.length) return [];
    const idsOf = (t: string) => [...new Set(rows.filter((r) => r.ownerType === t).map((r) => r.ownerId))];
    const vehicleIds = idsOf("vehicle");
    const driverIds = idsOf("driver");
    const vendorIds = idsOf("vendor");
    const fileIds = rows.filter((r) => r.fileId).map((r) => r.fileId!);
    const vehicleLabels = vehicleIds.length
      ? (await col<VehicleRow>("vehicles").find({ _id: { $in: vehicleIds } }, { projection: { registrationNumber: 1 } }).toArray()).map((v) => [v._id, v.registrationNumber] as const)
      : [];
    const driverLabels = driverIds.length
      ? (await col<DriverRow>("drivers").find({ _id: { $in: driverIds } }, { projection: { name: 1 } }).toArray()).map((d) => [d._id, d.name] as const)
      : [];
    const vendorLabels = vendorIds.length
      ? (await col<VendorRow>("vendors").find({ _id: { $in: vendorIds } }, { projection: { name: 1 } }).toArray()).map((v) => [v._id, v.name] as const)
      : [];
    const fileRows = fileIds.length ? await col<Doc>("files").find({ _id: { $in: fileIds } }, { projection: { fileName: 1 } }).toArray() : [];
    const labels = new Map<string, string>([...vehicleLabels, ...driverLabels, ...vendorLabels]);
    return rows.map((d) => ({
      id: d.id,
      ownerType: d.ownerType as DocumentOwnerType,
      ownerId: d.ownerId,
      ownerLabel: labels.get(d.ownerId) ?? "—",
      docType: d.docType,
      number: d.number,
      issuedOn: d.issuedOn,
      expiresOn: d.expiresOn,
      expiryStatus: documentExpiryStatus(d.expiresOn, today),
      daysToExpiry: d.expiresOn ? daysBetween(today, d.expiresOn) : null,
      issuingAuthority: d.issuingAuthority,
      file: d.fileId ? { id: d.fileId, fileName: (fileRows.find((f) => f._id === d.fileId)?.fileName as string | undefined) ?? "file" } : null,
      notes: d.notes,
      current: d.isCurrent === 1,
      createdAt: d.createdAt.toISOString(),
      version: d.version,
    }));
  }
}

export const documentsService = new DocumentsService();
