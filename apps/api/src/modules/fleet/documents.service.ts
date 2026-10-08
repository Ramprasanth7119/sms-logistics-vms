import { Injectable } from "@nestjs/common";
import {
  type ComplianceSummary,
  type DocumentInput,
  type DocumentItem,
  type DocumentListQuery,
  type DocumentUpdate,
  type DocumentOwnerType,
  type Page,
  REQUIRED_DOCUMENTS,
  type RenewDocumentRequest,
} from "@vms/contracts";
import { documents, drivers, files, type Transaction, vehicleDriverAssignments, vehicles, vendors } from "@vms/db";
import { daysBetween, documentExpiryStatus, EXPIRING_SOON_DAYS, uuidv7 } from "@vms/domain";
import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, changes, definedOnly, found, inOrder } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";

type DocumentRow = typeof documents.$inferSelect;

/**
 * Vehicle, driver and vendor documents with versioned renewals. The current version of each
 * document type is the one used for compliance; renewals keep the previous versions as history.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(actor: AuthContext, query: DocumentListQuery & { limit: number }): Promise<Page<DocumentItem>> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const filters: SQL[] = [isNull(documents.deletedAt)];
      if (!query.includeHistory) filters.push(eq(documents.isCurrent, 1));
      if (query.ownerType) filters.push(eq(documents.ownerType, query.ownerType));
      if (query.ownerId) filters.push(eq(documents.ownerId, query.ownerId));
      if (query.docType) filters.push(eq(documents.docType, query.docType));
      const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
      switch (query.expiry) {
        case "expired":
          filters.push(lt(documents.expiresOn, settings.today));
          break;
        case "expiring_soon":
          filters.push(and(gte(documents.expiresOn, settings.today), lte(documents.expiresOn, soon))!);
          break;
        case "valid":
          filters.push(sql`${documents.expiresOn} > ${soon}`);
          break;
        case "no_expiry":
          filters.push(isNull(documents.expiresOn));
          break;
      }
      if (actor.scope === "self") filters.push(await this.selfOwnerFilter(tx, actor));
      if (query.cursor) {
        // Keyset pagination over (expires_on asc nulls last, id).
        const [exp, cid] = query.cursor.split("|");
        filters.push(
          exp
            ? sql`(${documents.expiresOn} > ${exp}::date or (${documents.expiresOn} = ${exp}::date and ${documents.id} > ${cid}::uuid) or ${documents.expiresOn} is null)`
            : sql`(${documents.expiresOn} is null and ${documents.id} > ${cid}::uuid)`,
        );
      }

      const rows = await tx
        .select()
        .from(documents)
        .where(and(...filters))
        .orderBy(sql`${documents.expiresOn} asc nulls last`, documents.id)
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit);
      const last = page[page.length - 1];
      return {
        items: await this.enrich(tx, page, settings.today),
        nextCursor: rows.length > query.limit && last ? `${last.expiresOn ?? ""}|${last.id}` : null,
      };
    });
  }

  /** Offline clients choose the id, so that edits made offline can refer to the new document. */
  async create(actor: AuthContext, { id = uuidv7(), ...input }: DocumentInput): Promise<DocumentItem> {
    await this.db.tx(async (tx) => {
      const vendorId = await this.resolveOwner(tx, input.ownerType, input.ownerId);
      if (input.fileId) await this.assertFile(tx, input.fileId, input.ownerType, input.ownerId);
      try {
        await tx.insert(documents).values({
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
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict("This record already has a current document of this type. Renew it instead.");
        throw err;
      }
      await this.syncDriverLicence(tx, actor, input.ownerType, input.ownerId, input.docType, input);
      await this.audit.record(tx, { action: "document.created", entityType: "document", entityId: id, after: input });
      await this.events.emit(tx, {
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
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, version);
      if (!current.isCurrent) throw Errors.conflict("Only the current version of a document can be edited.");
      if (fields.fileId) await this.assertFile(tx, fields.fileId, current.ownerType as DocumentOwnerType, current.ownerId);
      const patch = definedOnly(fields);
      await tx.update(documents).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(documents.version) }).where(eq(documents.id, id));
      await this.syncDriverLicence(tx, actor, current.ownerType as DocumentOwnerType, current.ownerId, current.docType, fields);
      await this.audit.record(tx, { action: "document.updated", entityType: "document", entityId: id, ...changes(current as unknown as Record<string, unknown>, patch) });
    });
    return this.get(actor, id);
  }

  /** Replace the current version with a renewed document; the old version stays as history. */
  async renew(actor: AuthContext, id: string, input: RenewDocumentRequest): Promise<DocumentItem> {
    const newId = input.newId ?? uuidv7();
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, id);
      assertVersion(current, input.version);
      if (!current.isCurrent) throw Errors.conflict("This document was already renewed.");
      if (input.fileId) await this.assertFile(tx, input.fileId, current.ownerType as DocumentOwnerType, current.ownerId);
      await tx.update(documents).set({ isCurrent: 0, updatedBy: actor.userId, version: bumpVersion(documents.version) }).where(eq(documents.id, id));
      await tx.insert(documents).values({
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
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await this.syncDriverLicence(tx, actor, current.ownerType as DocumentOwnerType, current.ownerId, current.docType, input);
      const payload = { documentId: newId, previousId: id, docType: current.docType, expiresOn: input.expiresOn ?? null };
      await this.audit.record(tx, { action: "document.renewed", entityType: "document", entityId: newId, before: { expiresOn: current.expiresOn }, after: payload });
      await this.events.emit(tx, { type: "document.renewed", aggregateType: current.ownerType, aggregateId: current.ownerId, vendorId: current.vendorId, payload });
    });
    return this.get(actor, newId);
  }

  async remove(actor: AuthContext, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      const current = await this.lock(tx, id);
      await tx.update(documents).set({ deletedAt: new Date(), updatedBy: actor.userId, version: bumpVersion(documents.version) }).where(eq(documents.id, id));
      // Restore the previous version as current, if there was one.
      if (current.isCurrent && current.supersedesId) {
        await tx.update(documents).set({ isCurrent: 1 }).where(and(eq(documents.id, current.supersedesId), isNull(documents.deletedAt)));
      }
      await this.audit.record(tx, { action: "document.deleted", entityType: "document", entityId: id, before: { docType: current.docType, ownerId: current.ownerId } });
    });
  }

  async get(actor: AuthContext, id: string): Promise<DocumentItem> {
    return this.db.tx(async (tx) => found((await this.loadMany(tx, actor, [id], { includeHistory: true }))[0], "Document"));
  }

  /** The given documents that the caller can see (missing ids are omitted). */
  async loadMany(tx: Transaction, actor: AuthContext, ids: string[], options: { includeHistory?: boolean } = {}): Promise<DocumentItem[]> {
    if (!ids.length) return [];
    const settings = await tenantSettings(tx);
    const filters: SQL[] = [inArray(documents.id, ids), isNull(documents.deletedAt)];
    if (!options.includeHistory) filters.push(eq(documents.isCurrent, 1));
    if (actor.scope === "self") filters.push(await this.selfOwnerFilter(tx, actor));
    return this.enrich(tx, await tx.select().from(documents).where(and(...filters)), settings.today);
  }

  /**
   * Compliance across the fleet: each active vehicle/driver is counted once, in its worst state.
   * Vehicles: required documents (RC, insurance, PUC, fitness). Drivers: the licence on the driver record.
   */
  compliance(): Promise<ComplianceSummary> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const soon = addDays(settings.today, EXPIRING_SOON_DAYS);
      const required = REQUIRED_DOCUMENTS.vehicle ?? [];
      const vehicleRows = await tx.execute<{ state: string; n: number }>(sql`
        with v as (
          select id from ${vehicles} where ${vehicles.deletedAt} is null and ${vehicles.lifecycleStatus} = 'active'
        ), d as (
          select owner_id, doc_type, expires_on from ${documents}
          where owner_type = 'vehicle' and is_current = 1 and deleted_at is null
        ), s as (
          select v.id,
            case
              when exists (select 1 from d where d.owner_id = v.id and d.expires_on < ${settings.today}) then 'expired'
              when (select count(distinct doc_type) from d where d.owner_id = v.id and d.doc_type = any(${sql.raw(`array[${required.map((r) => `'${r}'`).join(",")}]`)})) < ${required.length} then 'missing'
              when exists (select 1 from d where d.owner_id = v.id and d.expires_on <= ${soon}) then 'expiring'
              else 'valid'
            end as state
          from v
        )
        select state, count(*)::int as n from s group by state`);
      const driverRows = await tx
        .select({
          state: sql<string>`case when ${drivers.licenseExpiry} < ${settings.today} then 'expired' when ${drivers.licenseExpiry} <= ${soon} then 'expiring' else 'valid' end`,
          n: sql<number>`count(*)::int`,
        })
        .from(drivers)
        .where(and(isNull(drivers.deletedAt), ne(drivers.status, "inactive")))
        .groupBy(sql`1`);
      const pick = (rows: { state: string; n: number }[]) => ({
        valid: rows.find((r) => r.state === "valid")?.n ?? 0,
        expiringSoon: rows.find((r) => r.state === "expiring")?.n ?? 0,
        expired: rows.find((r) => r.state === "expired")?.n ?? 0,
        missing: rows.find((r) => r.state === "missing")?.n ?? 0,
      });
      return { vehicles: pick(vehicleRows.rows), drivers: pick(driverRows) };
    });
  }

  // ── internals ──

  private async lock(tx: Transaction, id: string): Promise<DocumentRow> {
    return found((await tx.select().from(documents).where(and(eq(documents.id, id), isNull(documents.deletedAt))).for("update"))[0], "Document");
  }

  /** The owner must exist and be visible; returns the vendor that scopes the document. */
  private async resolveOwner(tx: Transaction, ownerType: DocumentOwnerType, ownerId: string): Promise<string | null> {
    switch (ownerType) {
      case "vehicle":
        return found((await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(and(eq(vehicles.id, ownerId), isNull(vehicles.deletedAt))))[0], "Vehicle").vendorId;
      case "driver":
        return found((await tx.select({ vendorId: drivers.vendorId }).from(drivers).where(and(eq(drivers.id, ownerId), isNull(drivers.deletedAt))))[0], "Driver").vendorId;
      case "vendor":
        return found((await tx.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.id, ownerId), isNull(vendors.deletedAt))))[0], "Vendor").id;
    }
  }

  /** Attachments must be uploaded files belonging to the same owner. */
  private async assertFile(tx: Transaction, fileId: string, ownerType: string, ownerId: string): Promise<void> {
    const file = (await tx.select().from(files).where(and(eq(files.id, fileId), isNull(files.deletedAt))))[0];
    if (!file || file.ownerType !== ownerType || file.ownerId !== ownerId) {
      throw Errors.validation([{ path: "fileId", message: "Attach a file uploaded for this record" }]);
    }
    if (file.status !== "uploaded") throw Errors.validation([{ path: "fileId", message: "The file upload has not completed" }]);
  }

  /** A renewed driving licence updates the licence number and expiry on the driver record. */
  private async syncDriverLicence(
    tx: Transaction,
    actor: AuthContext,
    ownerType: DocumentOwnerType,
    ownerId: string,
    docType: string,
    doc: { number?: string | null; expiresOn?: string | null },
  ): Promise<void> {
    if (ownerType !== "driver" || docType !== "licence") return;
    const patch = definedOnly({ licenseExpiry: doc.expiresOn ?? undefined, licenseNumber: doc.number?.replace(/[\s-]/g, "").toUpperCase() ?? undefined });
    if (!Object.keys(patch).length) return;
    await tx.update(drivers).set({ ...patch, updatedBy: actor.userId, version: bumpVersion(drivers.version) }).where(eq(drivers.id, ownerId));
  }

  /** Drivers see only their own documents and those of the vehicle they currently drive. */
  private async selfOwnerFilter(tx: Transaction, actor: AuthContext): Promise<SQL> {
    const me = (await tx.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, actor.userId)))[0];
    if (!me) return sql`false`;
    const vehicle = (
      await tx
        .select({ vehicleId: vehicleDriverAssignments.vehicleId })
        .from(vehicleDriverAssignments)
        .where(and(eq(vehicleDriverAssignments.driverId, me.id), isNull(vehicleDriverAssignments.endsAt)))
    )[0];
    return or(
      and(eq(documents.ownerType, "driver"), eq(documents.ownerId, me.id)),
      vehicle ? and(eq(documents.ownerType, "vehicle"), eq(documents.ownerId, vehicle.vehicleId)) : sql`false`,
    )!;
  }

  private async enrich(tx: Transaction, rows: DocumentRow[], today: string): Promise<DocumentItem[]> {
    if (!rows.length) return [];
    const idsOf = (t: string) => [...new Set(rows.filter((r) => r.ownerType === t).map((r) => r.ownerId))];
    const [vehicleLabels, driverLabels, vendorLabels, fileRows] = await inOrder([
      idsOf("vehicle").length ? tx.select({ id: vehicles.id, label: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, idsOf("vehicle"))) : [],
      idsOf("driver").length ? tx.select({ id: drivers.id, label: drivers.name }).from(drivers).where(inArray(drivers.id, idsOf("driver"))) : [],
      idsOf("vendor").length ? tx.select({ id: vendors.id, label: vendors.name }).from(vendors).where(inArray(vendors.id, idsOf("vendor"))) : [],
      rows.some((r) => r.fileId)
        ? tx.select({ id: files.id, fileName: files.fileName }).from(files).where(and(inArray(files.id, rows.filter((r) => r.fileId).map((r) => r.fileId!)), isNotNull(files.id)))
        : [],
    ]);
    const labels = new Map([...vehicleLabels, ...driverLabels, ...vendorLabels].map((l) => [l.id, l.label]));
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
      file: d.fileId ? { id: d.fileId, fileName: fileRows.find((f) => f.id === d.fileId)?.fileName ?? "file" } : null,
      notes: d.notes,
      current: d.isCurrent === 1,
      createdAt: d.createdAt.toISOString(),
      version: d.version,
    }));
  }
}

