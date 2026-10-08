import { Injectable } from "@nestjs/common";
import type { BillInput, BillItem, FinanceSummary, InvoiceDetail, InvoiceInput, InvoiceItem, Page, PaymentInput, PaymentItem } from "@vms/contracts";
import {
  bills,
  branches,
  customers,
  files,
  financeCategories,
  financeEntries,
  invoiceLines,
  invoices,
  paymentAllocations,
  payments,
  suppliers,
  type Transaction,
  tenants,
  trips,
  tripStops,
  vehicles,
  vendors,
} from "@vms/db";
import { addAmounts, ageBucket, gstinState, invoiceNumber, invoiceTotals, lineTotals, paymentStatus, subtractAmounts, taxTypeFor, uuidv7 } from "@vms/domain";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, notInArray, type SQL, sql } from "drizzle-orm";
import type { AuthContext } from "../../common/context/request-context";
import { Errors } from "../../common/errors";
import { isUniqueViolation } from "../../common/pg-errors";
import { assertVersion, bumpVersion, found, inOrder } from "../../common/query";
import { addDays, tenantSettings } from "../../common/tenant-settings";
import { DatabaseService } from "../../infra/database/database.service";
import { AuditService } from "../audit/audit.service";
import { EventsService } from "../events/events.service";
import { assertOpenPeriod, closedUntil, postAutomatic } from "./postings";

type InvoiceRow = typeof invoices.$inferSelect;
type BillRow = typeof bills.$inferSelect;
const NONE = "00000000-0000-0000-0000-000000000000";
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const cmp = (a: string, b: string) => Number(a) - Number(b);

/** Customer invoices (GST), supplier bills and payments; receivables, payables and GST summary. */
@Injectable()
export class BillingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  // ── invoices ──

  listInvoices(q: { customerId?: string; status?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<InvoiceItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(invoices.deletedAt)];
      if (q.customerId) filters.push(eq(invoices.customerId, q.customerId));
      if (q.status === "outstanding") filters.push(inArray(invoices.status, ["issued", "partially_paid"]));
      else if (q.status) filters.push(eq(invoices.status, q.status));
      if (q.from) filters.push(gte(invoices.invoiceDate, q.from));
      if (q.to) filters.push(lte(invoices.invoiceDate, q.to));
      if (q.cursor) {
        const [d, id] = q.cursor.split("|");
        filters.push(sql`(${invoices.invoiceDate}, ${invoices.id}) < (${d}::date, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(invoices)
        .where(and(...filters))
        .orderBy(desc(invoices.invoiceDate), desc(invoices.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.invoiceItems(tx, page), nextCursor: rows.length > q.limit && last ? `${last.invoiceDate}|${last.id}` : null };
    });
  }

  getInvoice(id: string): Promise<InvoiceDetail> {
    return this.db.tx(async (tx) => {
      const inv = found((await tx.select().from(invoices).where(and(eq(invoices.id, id), isNull(invoices.deletedAt))))[0], "Invoice");
      const [item] = await this.invoiceItems(tx, [inv]);
      const [lines, customer, branch, tenant, pays] = await inOrder([
        tx
          .select({ l: invoiceLines, tripCode: trips.code })
          .from(invoiceLines)
          .leftJoin(trips, eq(trips.id, invoiceLines.tripId))
          .where(eq(invoiceLines.invoiceId, id))
          .orderBy(asc(invoiceLines.seq)),
        tx.select().from(customers).where(eq(customers.id, inv.customerId)),
        tx.select().from(branches).where(eq(branches.id, inv.branchId ?? NONE)),
        tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, inv.tenantId)),
        tx
          .select({ id: payments.id, date: payments.paymentDate, amount: paymentAllocations.amount, mode: payments.mode, reference: payments.reference })
          .from(paymentAllocations)
          .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
          .where(eq(paymentAllocations.invoiceId, id))
          .orderBy(asc(payments.paymentDate)),
      ]);
      const b = branch[0];
      return {
        ...item!,
        branch: b ? { id: b.id, name: b.name, gstin: b.gstin, address: b.address as Record<string, unknown> } : null,
        seller: { name: tenant[0]?.name ?? "", gstin: inv.supplierGstin },
        customerAddress: (customer[0]?.billingAddress as Record<string, unknown>) ?? {},
        supplierGstin: inv.supplierGstin,
        customerGstin: inv.customerGstin,
        placeOfSupply: inv.placeOfSupply,
        subtotal: inv.subtotal,
        discount: inv.discount,
        notes: inv.notes,
        lines: lines.map(({ l, tripCode }) => ({
          id: l.id,
          seq: l.seq,
          tripId: l.tripId,
          tripCode,
          description: l.description,
          hsnSac: l.hsnSac,
          quantity: l.quantity,
          unit: l.unit,
          rate: l.rate,
          amount: l.amount,
          discount: l.discount,
          gstRate: l.gstRate,
          taxAmount: l.taxAmount,
        })),
        payments: pays.map((p) => ({ id: p.id, date: p.date, amount: p.amount, mode: p.mode, reference: p.reference })),
        issuedAt: inv.issuedAt?.toISOString() ?? null,
        cancelReason: inv.cancelReason,
      };
    });
  }

  /** A draft invoice: completed trips of the customer (one line each, at the trip's income) and/or manual lines. */
  async createInvoice(actor: AuthContext, input: InvoiceInput): Promise<InvoiceDetail> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const customer = found((await tx.select().from(customers).where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt))))[0], "Customer");
      const gstRate = input.gstRate ?? "12";
      const lines: { tripId: string | null; description: string; hsnSac: string; quantity: string; unit: string; rate: string; discount: string; gstRate: string }[] = [];
      if (input.tripIds?.length) {
        const rows = await tx.select().from(trips).where(and(inArray(trips.id, input.tripIds), isNull(trips.deletedAt)));
        if (rows.length !== new Set(input.tripIds).size) throw Errors.validation([{ path: "tripIds", message: "Some trips were not found" }]);
        const billed = await this.billedTrips(tx, input.tripIds);
        for (const t of rows) {
          if (t.status !== "completed") throw Errors.validation([{ path: "tripIds", message: `${t.code} is not completed` }]);
          if (t.customerId !== customer.id) throw Errors.validation([{ path: "tripIds", message: `${t.code} is for another customer` }]);
          if (billed.has(t.id)) throw Errors.conflict(`${t.code} is already on another invoice.`);
          if (!t.incomeAmount || Number(t.incomeAmount) <= 0) throw Errors.validation([{ path: "tripIds", message: `${t.code} has no income to bill` }]);
        }
        const ends = await tx
          .select({ tripId: tripStops.tripId, seq: tripStops.seq, name: tripStops.name })
          .from(tripStops)
          .where(inArray(tripStops.tripId, input.tripIds))
          .orderBy(asc(tripStops.seq));
        for (const t of rows.sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0))) {
          const stops = ends.filter((s) => s.tripId === t.id);
          lines.push({
            tripId: t.id,
            description: `Freight ${t.code}${t.lrNumber ? ` (LR ${t.lrNumber})` : ""}: ${stops[0]?.name ?? ""} → ${stops[stops.length - 1]?.name ?? ""}, ${t.completedAt?.toISOString().slice(0, 10)}${t.actualDistanceKm ? `, ${t.actualDistanceKm} km` : ""}`,
            hsnSac: "9965",
            quantity: "1",
            unit: "trip",
            rate: t.incomeAmount!,
            discount: "0.00",
            gstRate,
          });
        }
      }
      for (const l of input.lines ?? []) {
        lines.push({ tripId: l.tripId ?? null, description: l.description, hsnSac: l.hsnSac ?? "9965", quantity: l.quantity, unit: l.unit ?? "nos", rate: l.rate, discount: l.discount ?? "0.00", gstRate: l.gstRate });
      }
      if (!lines.length) throw Errors.validation([{ path: "lines", message: "Add at least one trip or line" }]);
      const branch = await this.sellerBranch(tx, input.branchId ?? null);
      const placeOfSupply = input.placeOfSupply ?? gstinState(customer.gstin);
      const taxType = taxTypeFor(branch?.gstin ?? null, placeOfSupply);
      const totals = invoiceTotals(lines, taxType);
      await tx.insert(invoices).values({
        id,
        tenantId: actor.tenantId!,
        branchId: branch?.id ?? null,
        customerId: customer.id,
        invoiceDate: input.invoiceDate,
        dueDate: input.dueDate ?? addDays(input.invoiceDate, customer.paymentTermsDays),
        supplierGstin: branch?.gstin ?? null,
        customerGstin: customer.gstin,
        placeOfSupply,
        taxType,
        ...totals,
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      await tx.insert(invoiceLines).values(lines.map((l, seq) => ({ id: uuidv7(), tenantId: actor.tenantId!, invoiceId: id, seq, ...l, ...lineTotals(l) })).map(({ taxable: _t, ...l }) => l));
      await this.audit.record(tx, { action: "invoice.created", entityType: "invoice", entityId: id, after: { customerId: customer.id, total: totals.total, lines: lines.length } });
    });
    return this.getInvoice(id);
  }

  /** Issue: assign the next number of the financial year; the invoice can no longer change (cancel instead). */
  async issueInvoice(actor: AuthContext, id: string, version: number): Promise<InvoiceDetail> {
    await this.db.tx(async (tx) => {
      const inv = await this.lockInvoice(tx, id);
      assertVersion(inv, version);
      if (inv.status !== "draft") throw Errors.conflict("Only a draft invoice can be issued.");
      await assertOpenPeriod(tx, actor.tenantId!, inv.invoiceDate);
      const fy = invoiceNumber(inv.invoiceDate, 0).split("/")[1]!;
      const [{ n }] = (await tx.execute<{ n: string }>(sql`select next_tenant_counter(${`invoice:${fy}`}) as n`)).rows as [{ n: string }];
      const number = invoiceNumber(inv.invoiceDate, Number(n));
      await tx
        .update(invoices)
        .set({ status: "issued", number, issuedAt: new Date(), updatedBy: actor.userId, version: bumpVersion(invoices.version) })
        .where(eq(invoices.id, id));
      await this.audit.record(tx, { action: "invoice.issued", entityType: "invoice", entityId: id, after: { number, total: inv.total } });
      await this.events.emit(tx, { type: "invoice.issued", aggregateType: "invoice", aggregateId: id, payload: { invoiceId: id, number, total: inv.total, customerId: inv.customerId } });
    });
    return this.getInvoice(id);
  }

  async cancelInvoice(actor: AuthContext, id: string, input: { reason?: string | null; version: number }): Promise<InvoiceDetail> {
    if (!input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    await this.db.tx(async (tx) => {
      const inv = await this.lockInvoice(tx, id);
      assertVersion(inv, input.version);
      if (inv.status === "cancelled") throw Errors.conflict("The invoice is already cancelled.");
      if (Number(inv.paid) > 0) throw Errors.conflict("Payments were received against this invoice. Issue a credit note instead (not yet available).");
      await tx
        .update(invoices)
        .set({ status: "cancelled", cancelledAt: new Date(), cancelReason: input.reason!, updatedBy: actor.userId, version: bumpVersion(invoices.version) })
        .where(eq(invoices.id, id));
      await this.audit.record(tx, { action: "invoice.cancelled", entityType: "invoice", entityId: id, after: { reason: input.reason } });
    });
    return this.getInvoice(id);
  }

  /** Completed trips of a customer with income, not yet on a (non-cancelled) invoice. */
  unbilledTrips(customerId: string): Promise<{ id: string; code: string; completedAt: string | null; incomeAmount: string | null; lrNumber: string | null }[]> {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ id: trips.id, code: trips.code, completedAt: trips.completedAt, incomeAmount: trips.incomeAmount, lrNumber: trips.lrNumber })
        .from(trips)
        .where(and(eq(trips.customerId, customerId), eq(trips.status, "completed"), isNull(trips.deletedAt), sql`${trips.incomeAmount} > 0`, this.notBilledSql()))
        .orderBy(asc(trips.completedAt))
        .limit(500);
      return rows.map((r) => ({ ...r, completedAt: r.completedAt?.toISOString() ?? null }));
    });
  }

  // ── bills ──

  listBills(q: { supplierId?: string; status?: string; cursor?: string; limit: number }): Promise<Page<BillItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [isNull(bills.deletedAt)];
      if (q.supplierId) filters.push(eq(bills.supplierId, q.supplierId));
      if (q.status === "outstanding") filters.push(inArray(bills.status, ["approved", "partially_paid"]));
      else if (q.status) filters.push(eq(bills.status, q.status));
      if (q.cursor) {
        const [d, id] = q.cursor.split("|");
        filters.push(sql`(${bills.billDate}, ${bills.id}) < (${d}::date, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(bills)
        .where(and(...filters))
        .orderBy(desc(bills.billDate), desc(bills.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.billItems(tx, page), nextCursor: rows.length > q.limit && last ? `${last.billDate}|${last.id}` : null };
    });
  }

  async createBill(actor: AuthContext, input: BillInput): Promise<BillItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const supplier = found((await tx.select().from(suppliers).where(and(eq(suppliers.id, input.supplierId), isNull(suppliers.deletedAt))))[0], "Supplier");
      const cat = found((await tx.select().from(financeCategories).where(eq(financeCategories.id, input.categoryId)))[0], "Category");
      if (cat.kind !== "expense") throw Errors.validation([{ path: "categoryId", message: "Choose an expense category" }]);
      if (input.vehicleId) {
        const v = (await tx.select({ vendorId: vehicles.vendorId }).from(vehicles).where(eq(vehicles.id, input.vehicleId)))[0];
        if (!v || v.vendorId !== input.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the vendor" }]);
      }
      const tax = input.taxAmount ?? "0.00";
      try {
        await tx.insert(bills).values({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          supplierId: supplier.id,
          vehicleId: input.vehicleId ?? null,
          categoryId: cat.id,
          billNumber: input.billNumber,
          billDate: input.billDate,
          dueDate: input.dueDate ?? addDays(input.billDate, 30),
          amount: input.amount,
          taxAmount: tax,
          total: addAmounts(input.amount, tax),
          fileId: input.fileId ?? null,
          description: input.description ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.conflict(`Bill ${input.billNumber} from ${supplier.name} is already recorded.`);
        throw err;
      }
      await this.audit.record(tx, { action: "bill.created", entityType: "bill", entityId: id, after: { supplierId: supplier.id, billNumber: input.billNumber, total: addAmounts(input.amount, tax) } });
    });
    return (await this.db.tx(async (tx) => this.billItems(tx, [await this.lockBill(tx, id)])))[0]!;
  }

  /** Approving a bill posts its expense (amount before tax: input GST is claimed separately). */
  async approveBill(actor: AuthContext, id: string, version: number): Promise<BillItem> {
    await this.db.tx(async (tx) => {
      const b = await this.lockBill(tx, id);
      assertVersion(b, version);
      if (b.status !== "draft") throw Errors.conflict("Only a draft bill can be approved.");
      const cat = (await tx.select({ code: financeCategories.code }).from(financeCategories).where(eq(financeCategories.id, b.categoryId)))[0]!;
      await tx.update(bills).set({ status: "approved", approvedBy: actor.userId, approvedAt: new Date(), version: bumpVersion(bills.version) }).where(eq(bills.id, id));
      await postAutomatic(tx, {
        tenantId: b.tenantId,
        vendorId: b.vendorId,
        kind: "expense",
        categoryCode: cat.code,
        source: "bill",
        sourceId: b.id,
        at: new Date(`${b.billDate}T06:30:00Z`),
        amount: b.amount,
        taxAmount: b.taxAmount,
        total: b.total,
        vehicleId: b.vehicleId,
        supplierId: b.supplierId,
        reference: b.billNumber,
        description: b.description,
      });
      await this.audit.record(tx, { action: "bill.approved", entityType: "bill", entityId: id, after: { total: b.total } });
    });
    return (await this.db.tx(async (tx) => this.billItems(tx, [await this.lockBill(tx, id)])))[0]!;
  }

  async cancelBill(actor: AuthContext, id: string, version: number): Promise<BillItem> {
    await this.db.tx(async (tx) => {
      const b = await this.lockBill(tx, id);
      assertVersion(b, version);
      if (b.status === "cancelled") throw Errors.conflict("The bill is already cancelled.");
      if (Number(b.paid) > 0) throw Errors.conflict("The bill has payments. It cannot be cancelled.");
      if (b.status === "approved") {
        // Its expense was posted: reverse it.
        const [entry] = await tx.select().from(financeEntries).where(and(eq(financeEntries.source, "bill"), eq(financeEntries.sourceId, b.id), isNull(financeEntries.reversesId), isNull(financeEntries.reversedById)));
        if (entry) {
          const reversalId = uuidv7();
          const settings = await tenantSettings(tx);
          const until = await closedUntil(tx, actor.tenantId!);
          const now = new Date();
          await tx.insert(financeEntries).values({
            ...entry,
            id: reversalId,
            entryDate: until && entry.entryDate <= until ? settings.today : entry.entryDate,
            amount: subtractAmounts("0.00", entry.amount),
            taxAmount: subtractAmounts("0.00", entry.taxAmount),
            total: subtractAmounts("0.00", entry.total),
            description: `Reversal: bill ${b.billNumber} cancelled`,
            reversesId: entry.id,
            reversedById: null,
            postedBy: actor.userId,
            postedAt: now,
            createdBy: actor.userId,
            createdAt: now,
            updatedAt: now,
            version: 1,
          });
          await tx.update(financeEntries).set({ reversedById: reversalId }).where(eq(financeEntries.id, entry.id));
        }
      }
      await tx.update(bills).set({ status: "cancelled", version: bumpVersion(bills.version) }).where(eq(bills.id, id));
      await this.audit.record(tx, { action: "bill.cancelled", entityType: "bill", entityId: id });
    });
    return (await this.db.tx(async (tx) => this.billItems(tx, [await this.lockBill(tx, id)])))[0]!;
  }

  // ── payments ──

  listPayments(q: { direction?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<PaymentItem>> {
    return this.db.tx(async (tx) => {
      const filters: SQL[] = [];
      if (q.direction) filters.push(eq(payments.direction, q.direction));
      if (q.from) filters.push(gte(payments.paymentDate, q.from));
      if (q.to) filters.push(lte(payments.paymentDate, q.to));
      if (q.cursor) {
        const [d, id] = q.cursor.split("|");
        filters.push(sql`(${payments.paymentDate}, ${payments.id}) < (${d}::date, ${id}::uuid)`);
      }
      const rows = await tx
        .select()
        .from(payments)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(payments.paymentDate), desc(payments.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: await this.paymentItems(tx, page), nextCursor: rows.length > q.limit && last ? `${last.paymentDate}|${last.id}` : null };
    });
  }

  /** Record money received or paid and apply it to invoices / bills; any rest stays as an advance. */
  async createPayment(actor: AuthContext, input: PaymentInput): Promise<PaymentItem> {
    const id = uuidv7();
    await this.db.tx(async (tx) => {
      const received = input.direction === "received";
      const partyId = received ? input.customerId : input.supplierId;
      if (!partyId) throw Errors.validation([{ path: received ? "customerId" : "supplierId", message: "Choose who paid or was paid" }]);
      if (received) found((await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, partyId)))[0], "Customer");
      else found((await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, partyId)))[0], "Supplier");
      let allocated = "0.00";
      for (const a of input.allocations) allocated = addAmounts(allocated, a.amount);
      if (cmp(allocated, input.amount) > 0) throw Errors.validation([{ path: "allocations", message: "Allocations exceed the payment" }]);
      await tx.insert(payments).values({
        id,
        tenantId: actor.tenantId!,
        direction: input.direction,
        customerId: received ? partyId : null,
        supplierId: received ? null : partyId,
        paymentDate: input.paymentDate,
        amount: input.amount,
        mode: input.mode,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
        unallocated: subtractAmounts(input.amount, allocated),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      for (const [i, a] of input.allocations.entries()) {
        if (received) {
          if (!a.invoiceId || a.billId) throw Errors.validation([{ path: `allocations.${i}`, message: "Apply receipts to invoices" }]);
          const inv = await this.lockInvoice(tx, a.invoiceId);
          if (inv.customerId !== partyId) throw Errors.validation([{ path: `allocations.${i}`, message: "The invoice is for another customer" }]);
          if (!["issued", "partially_paid"].includes(inv.status)) throw Errors.validation([{ path: `allocations.${i}`, message: `Invoice ${inv.number ?? "draft"} is not open for payment` }]);
          const paid = addAmounts(inv.paid, a.amount);
          if (cmp(paid, inv.total) > 0) throw Errors.validation([{ path: `allocations.${i}`, message: `More than the balance of ${inv.number}` }]);
          await tx.update(invoices).set({ paid, status: paymentStatus(inv.total, paid) === "paid" ? "paid" : "partially_paid", version: bumpVersion(invoices.version) }).where(eq(invoices.id, inv.id));
        } else {
          if (!a.billId || a.invoiceId) throw Errors.validation([{ path: `allocations.${i}`, message: "Apply payments to bills" }]);
          const b = await this.lockBill(tx, a.billId);
          if (b.supplierId !== partyId) throw Errors.validation([{ path: `allocations.${i}`, message: "The bill is from another supplier" }]);
          if (!["approved", "partially_paid"].includes(b.status)) throw Errors.validation([{ path: `allocations.${i}`, message: `Bill ${b.billNumber} is not approved` }]);
          const paid = addAmounts(b.paid, a.amount);
          if (cmp(paid, b.total) > 0) throw Errors.validation([{ path: `allocations.${i}`, message: `More than the balance of bill ${b.billNumber}` }]);
          await tx.update(bills).set({ paid, status: paymentStatus(b.total, paid) === "paid" ? "paid" : "partially_paid", version: bumpVersion(bills.version) }).where(eq(bills.id, b.id));
        }
        await tx.insert(paymentAllocations).values({ id: uuidv7(), tenantId: actor.tenantId!, paymentId: id, invoiceId: a.invoiceId ?? null, billId: a.billId ?? null, amount: a.amount });
      }
      await this.audit.record(tx, { action: received ? "payment.received" : "payment.made", entityType: "payment", entityId: id, after: { amount: input.amount, allocations: input.allocations.length } });
      await this.events.emit(tx, { type: received ? "payment.received" : "payment.made", aggregateType: "payment", aggregateId: id, payload: { paymentId: id, amount: input.amount } });
    });
    return (await this.db.tx(async (tx) => this.paymentItems(tx, [found((await tx.select().from(payments).where(eq(payments.id, id)))[0], "Payment")])))[0]!;
  }

  // ── summary ──

  summary(actor: AuthContext, q: { from?: string; to?: string }): Promise<FinanceSummary> {
    return this.db.tx(async (tx) => {
      const settings = await tenantSettings(tx);
      const today = settings.today;
      const from = q.from ?? `${today.slice(0, 7)}-01`;
      const to = q.to ?? today;
      const openInvoices = await tx
        .select({ id: invoices.id, customerId: invoices.customerId, name: customers.name, due: invoices.dueDate, total: invoices.total, paid: invoices.paid })
        .from(invoices)
        .innerJoin(customers, eq(customers.id, invoices.customerId))
        .where(and(inArray(invoices.status, ["issued", "partially_paid"]), isNull(invoices.deletedAt)));
      const openBills = await tx
        .select({ id: bills.id, supplierId: bills.supplierId, name: suppliers.name, due: bills.dueDate, total: bills.total, paid: bills.paid })
        .from(bills)
        .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
        .where(and(inArray(bills.status, ["approved", "partially_paid"]), isNull(bills.deletedAt)));
      const ageing = (docs: { id: string; due: string; total: string; paid: string; name: string }[], party: (d: (typeof docs)[number] & Record<string, unknown>) => string) => {
        const b = { current: "0.00", d1_30: "0.00", d31_60: "0.00", d61_90: "0.00", d90plus: "0.00", total: "0.00" };
        const byParty = new Map<string, { id: string; name: string; balance: string }>();
        for (const d of docs) {
          const balance = subtractAmounts(d.total, d.paid);
          const key = { current: "current", "1-30": "d1_30", "31-60": "d31_60", "61-90": "d61_90", "90+": "d90plus" }[ageBucket(d.due, today)] as keyof typeof b;
          b[key] = addAmounts(b[key], balance);
          b.total = addAmounts(b.total, balance);
          const pid = party(d as never);
          const p = byParty.get(pid) ?? { id: pid, name: d.name, balance: "0.00" };
          p.balance = addAmounts(p.balance, balance);
          byParty.set(pid, p);
        }
        return { ...b, top: [...byParty.values()].sort((x, y) => cmp(y.balance, x.balance)).slice(0, 5) };
      };
      const [gstRows, inputTax, cashRows, pending, unbilled] = await inOrder([
        tx
          .select({ rate: invoiceLines.gstRate, taxable: sql<string>`sum(${invoiceLines.amount} - ${invoiceLines.discount})::numeric(14,2)::text`, tax: sql<string>`sum(${invoiceLines.taxAmount})::numeric(14,2)::text` })
          .from(invoiceLines)
          .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
          .where(and(ne(invoices.status, "draft"), ne(invoices.status, "cancelled"), gte(invoices.invoiceDate, from), lte(invoices.invoiceDate, to)))
          .groupBy(invoiceLines.gstRate),
        tx
          .select({ tax: sql<string>`coalesce(sum(${bills.taxAmount}), 0)::numeric(14,2)::text` })
          .from(bills)
          .where(and(notInArray(bills.status, ["draft", "cancelled"]), gte(bills.billDate, from), lte(bills.billDate, to), isNull(bills.deletedAt))),
        tx
          .select({ month: sql<string>`to_char(${payments.paymentDate}, 'YYYY-MM')`, direction: payments.direction, amount: sql<string>`sum(${payments.amount})::numeric(14,2)::text` })
          .from(payments)
          .where(gte(payments.paymentDate, addDays(today, -180)))
          .groupBy(sql`1`, payments.direction)
          .orderBy(sql`1`),
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(financeEntries)
          .where(and(eq(financeEntries.status, "submitted"), isNull(financeEntries.deletedAt))),
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(trips)
          .where(and(eq(trips.status, "completed"), isNull(trips.deletedAt), sql`${trips.customerId} is not null`, sql`${trips.incomeAmount} > 0`, this.notBilledSql())),
      ]);
      const outputs = await tx
        .select({ cgst: sql<string>`coalesce(sum(${invoices.cgst}),0)::text`, sgst: sql<string>`coalesce(sum(${invoices.sgst}),0)::text`, igst: sql<string>`coalesce(sum(${invoices.igst}),0)::text` })
        .from(invoices)
        .where(and(ne(invoices.status, "draft"), ne(invoices.status, "cancelled"), gte(invoices.invoiceDate, from), lte(invoices.invoiceDate, to)));
      const o = outputs[0]!;
      const outputTotal = addAmounts(o.cgst, o.sgst, o.igst);
      const months = new Map<string, { received: string; paid: string }>();
      for (const r of cashRows) {
        const m = months.get(r.month) ?? { received: "0.00", paid: "0.00" };
        if (r.direction === "received") m.received = addAmounts(m.received, r.amount);
        else m.paid = addAmounts(m.paid, r.amount);
        months.set(r.month, m);
      }
      return {
        receivables: ageing(openInvoices, (d) => d.customerId as string),
        payables: ageing(openBills, (d) => d.supplierId as string),
        gst: {
          from,
          to,
          outputCgst: addAmounts(o.cgst),
          outputSgst: addAmounts(o.sgst),
          outputIgst: addAmounts(o.igst),
          inputTax: addAmounts(inputTax[0]?.tax),
          net: subtractAmounts(outputTotal, addAmounts(inputTax[0]?.tax)),
          byRate: gstRows.map((r) => ({ rate: r.rate, taxable: r.taxable, tax: r.tax })).sort((a, b) => cmp(a.rate, b.rate)),
        },
        cashflow: [...months.entries()].map(([month, v]) => ({ month, ...v, net: subtractAmounts(v.received, v.paid) })),
        pendingApproval: pending[0]?.n ?? 0,
        unbilledTrips: unbilled[0]?.n ?? 0,
        closedUntil: await closedUntil(tx, actor.tenantId!),
      };
    });
  }

  // ── internals ──

  private notBilledSql(): SQL {
    return sql`not exists (select 1 from ${invoiceLines} l join ${invoices} i on i.id = l.invoice_id where l.trip_id = ${trips.id} and i.status <> 'cancelled')`;
  }

  private async billedTrips(tx: Transaction, tripIds: string[]): Promise<Set<string>> {
    const rows = await tx
      .select({ tripId: invoiceLines.tripId })
      .from(invoiceLines)
      .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .where(and(inArray(invoiceLines.tripId, tripIds), ne(invoices.status, "cancelled")));
    return new Set(rows.map((r) => r.tripId!));
  }

  /** The issuing branch: the one given, else the first with a GSTIN. */
  private async sellerBranch(tx: Transaction, branchId: string | null) {
    if (branchId) return found((await tx.select().from(branches).where(eq(branches.id, branchId)))[0], "Branch");
    return (await tx.select().from(branches).where(and(isNull(branches.deletedAt), sql`${branches.gstin} is not null`)).orderBy(asc(branches.code)))[0] ?? null;
  }

  private async lockInvoice(tx: Transaction, id: string): Promise<InvoiceRow> {
    return found((await tx.select().from(invoices).where(and(eq(invoices.id, id), isNull(invoices.deletedAt))).for("update"))[0], "Invoice");
  }

  private async lockBill(tx: Transaction, id: string): Promise<BillRow> {
    return found((await tx.select().from(bills).where(and(eq(bills.id, id), isNull(bills.deletedAt))).for("update"))[0], "Bill");
  }

  private async invoiceItems(tx: Transaction, rows: InvoiceRow[]): Promise<InvoiceItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings(tx);
    const custs = await tx.select({ id: customers.id, name: customers.name, gstin: customers.gstin }).from(customers).where(inArray(customers.id, [...new Set(rows.map((r) => r.customerId))]));
    return rows.map((r) => {
      const c = custs.find((x) => x.id === r.customerId);
      const open = ["issued", "partially_paid"].includes(r.status);
      return {
        id: r.id,
        number: r.number,
        customer: { id: r.customerId, name: c?.name ?? "—", gstin: c?.gstin ?? null },
        invoiceDate: r.invoiceDate,
        dueDate: r.dueDate,
        taxType: r.taxType as InvoiceItem["taxType"],
        taxable: r.taxable,
        cgst: r.cgst,
        sgst: r.sgst,
        igst: r.igst,
        total: r.total,
        paid: r.paid,
        balance: subtractAmounts(r.total, r.paid),
        status: r.status as InvoiceItem["status"],
        overdueDays: open ? Math.max(0, days(r.dueDate, settings.today)) : 0,
        version: r.version,
      };
    });
  }

  private async billItems(tx: Transaction, rows: BillRow[]): Promise<BillItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings(tx);
    const pick = (f: (r: BillRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x)), NONE];
    const [sups, vens, vehs, cats, fs] = await inOrder([
      tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, pick((r) => r.supplierId))),
      tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, pick((r) => r.vendorId))),
      tx.select({ id: vehicles.id, reg: vehicles.registrationNumber }).from(vehicles).where(inArray(vehicles.id, pick((r) => r.vehicleId))),
      tx.select({ id: financeCategories.id, name: financeCategories.name }).from(financeCategories).where(inArray(financeCategories.id, pick((r) => r.categoryId))),
      tx.select({ id: files.id, name: files.fileName }).from(files).where(inArray(files.id, pick((r) => r.fileId))),
    ]);
    return rows.map((r) => {
      const v = vehs.find((x) => x.id === r.vehicleId);
      const f = fs.find((x) => x.id === r.fileId);
      const open = ["approved", "partially_paid"].includes(r.status);
      return {
        id: r.id,
        supplier: { id: r.supplierId, name: sups.find((x) => x.id === r.supplierId)?.name ?? "—" },
        vendor: { id: r.vendorId, name: vens.find((x) => x.id === r.vendorId)?.name ?? "—" },
        vehicle: v ? { id: v.id, registrationNumber: v.reg } : null,
        category: { id: r.categoryId, name: cats.find((x) => x.id === r.categoryId)?.name ?? "—" },
        billNumber: r.billNumber,
        billDate: r.billDate,
        dueDate: r.dueDate,
        amount: r.amount,
        taxAmount: r.taxAmount,
        total: r.total,
        paid: r.paid,
        balance: subtractAmounts(r.total, r.paid),
        status: r.status as BillItem["status"],
        overdueDays: open ? Math.max(0, days(r.dueDate, settings.today)) : 0,
        file: f ? { id: f.id, fileName: f.name } : null,
        description: r.description,
        version: r.version,
      };
    });
  }

  private async paymentItems(tx: Transaction, rows: (typeof payments.$inferSelect)[]): Promise<PaymentItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [custs, sups, allocs] = await inOrder([
      tx.select({ id: customers.id, name: customers.name }).from(customers).where(inArray(customers.id, [...rows.map((r) => r.customerId).filter((x): x is string => !!x), NONE])),
      tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, [...rows.map((r) => r.supplierId).filter((x): x is string => !!x), NONE])),
      tx
        .select({ paymentId: paymentAllocations.paymentId, invoiceId: paymentAllocations.invoiceId, billId: paymentAllocations.billId, amount: paymentAllocations.amount, invoiceNo: invoices.number, billNo: bills.billNumber })
        .from(paymentAllocations)
        .leftJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
        .leftJoin(bills, eq(bills.id, paymentAllocations.billId))
        .where(inArray(paymentAllocations.paymentId, ids)),
    ]);
    return rows.map((r) => {
      const party = r.direction === "received" ? custs.find((c) => c.id === r.customerId) : sups.find((s) => s.id === r.supplierId);
      return {
        id: r.id,
        direction: r.direction as PaymentItem["direction"],
        party: { id: (r.customerId ?? r.supplierId)!, name: party?.name ?? "—" },
        paymentDate: r.paymentDate,
        amount: r.amount,
        unallocated: r.unallocated,
        mode: r.mode as PaymentItem["mode"],
        reference: r.reference,
        notes: r.notes,
        allocations: allocs
          .filter((a) => a.paymentId === r.id)
          .map((a) => ({ documentId: (a.invoiceId ?? a.billId)!, number: a.invoiceNo ?? a.billNo ?? "—", amount: a.amount })),
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}

