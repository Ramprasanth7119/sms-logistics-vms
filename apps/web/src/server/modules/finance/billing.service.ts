import "server-only";
import type { BillInput, BillItem, FinanceSummary, InvoiceDetail, InvoiceInput, InvoiceItem, Page, PaymentInput, PaymentItem } from "@vms/contracts";
import { addAmounts, ageBucket, todayIn, gstinState, invoiceNumber, invoiceTotals, lineTotals, paymentStatus, subtractAmounts, taxTypeFor, uuidv7, cmpDec, decOut, fixed, isPositive } from "@vms/domain";
import type { Filter } from "mongodb";
import { auditService } from "@/server/core/audit";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { eventsService } from "@/server/core/events";
import { col, type Doc, isUniqueViolation, sys, tx } from "@/server/core/mongo";
import { assertVersion, bumpVersion, found } from "@/server/core/query";
import { addDays, tenantSettings } from "@/server/core/tenant-settings";
import { beforeCursor } from "./finance.service";
import { assertOpenPeriod, closedUntil, postAutomatic } from "./postings";
import { nextTenantCounter } from "@/server/core/counters";
import { MANUALLY_SETTLED, type StoredBilling, tripBillingService } from "@/server/modules/trips/trip-billing";

// Port of apps/api/src/modules/finance/billing.service.ts.

type InvoiceRow = Doc;
type BillRow = Doc;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const cmp = cmpDec;
const asVersioned = (r: Doc) => r as unknown as { version: number };

/** Customer invoices (GST), supplier bills and payments; receivables, payables and GST summary. */
export class BillingService {
  // ── invoices ──

  async listInvoices(q: { customerId?: string; status?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<InvoiceItem>> {
    const filters: Filter<Doc>[] = [{ deletedAt: null }];
    if (q.customerId) filters.push({ customerId: q.customerId });
    if (q.status === "outstanding") filters.push({ status: { $in: ["issued", "partially_paid"] } });
    else if (q.status) filters.push({ status: q.status });
    if (q.from) filters.push({ invoiceDate: { $gte: q.from } });
    if (q.to) filters.push({ invoiceDate: { $lte: q.to } });
    if (q.cursor) filters.push(beforeCursor("invoiceDate", q.cursor));
    const rows = await col("invoices")
      .find({ $and: filters }, { sort: { invoiceDate: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.invoiceItems(page), nextCursor: rows.length > q.limit && last ? `${last.invoiceDate}|${last._id}` : null };
  }

  async getInvoice(id: string): Promise<InvoiceDetail> {
    const inv = found(await col("invoices").findOne({ _id: id, deletedAt: null }), "Invoice");
    const [item] = await this.invoiceItems([inv]);
    const lines = await col("invoice_lines").find({ invoiceId: id }, { sort: { seq: 1 } }).toArray();
    // invoice_lines left join trips (under the caller's scope)
    const tripIds = [...new Set(lines.map((l) => l.tripId as string | null).filter((x): x is string => !!x))];
    const tripCodes = new Map((tripIds.length ? await col("trips").find({ _id: { $in: tripIds } }, { projection: { _id: 1, code: 1 } }).toArray() : []).map((t) => [t._id, t.code as string]));
    const customer = await col("customers").findOne({ _id: inv.customerId });
    const b = inv.branchId ? await col("branches").findOne({ _id: inv.branchId }) : null;
    const tenant = await sys("tenants").findOne({ _id: inv.tenantId }, { projection: { name: 1 } });
    // payment_allocations join payments, ordered by payment date
    const allocs = await col("payment_allocations").find({ invoiceId: id }).toArray();
    const payRows = allocs.length ? await col("payments").find({ _id: { $in: [...new Set(allocs.map((a) => a.paymentId as string))] } }).toArray() : [];
    const payById = new Map(payRows.map((p) => [p._id, p]));
    const pays = allocs
      .filter((a) => payById.has(a.paymentId))
      .map((a) => {
        const p = payById.get(a.paymentId)!;
        return { id: p._id, date: p.paymentDate as string, amount: a.amount as string, mode: p.mode as string, reference: (p.reference ?? null) as string | null };
      })
      .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    return {
      ...item!,
      branch: b ? { id: b._id, name: b.name, gstin: b.gstin ?? null, address: (b.address as Record<string, unknown>) ?? {} } : null,
      seller: { name: (tenant?.name as string | undefined) ?? "", gstin: inv.supplierGstin ?? null },
      customerAddress: (customer?.billingAddress as Record<string, unknown>) ?? {},
      supplierGstin: inv.supplierGstin ?? null,
      customerGstin: inv.customerGstin ?? null,
      placeOfSupply: inv.placeOfSupply ?? null,
      subtotal: inv.subtotal,
      discount: inv.discount,
      notes: inv.notes ?? null,
      lines: lines.map((l) => ({
        id: l._id,
        seq: l.seq,
        tripId: l.tripId ?? null,
        tripCode: (l.tripId && tripCodes.get(l.tripId)) || null,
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
      payments: pays,
      issuedAt: (inv.issuedAt as Date | null)?.toISOString() ?? null,
      cancelReason: inv.cancelReason ?? null,
    };
  }

  /** A draft invoice: completed trips of the customer (one line each, at the trip's income) and/or manual lines. */
  async createInvoice(actor: AuthContext, input: InvoiceInput): Promise<InvoiceDetail> {
    const id = uuidv7();
    await tx(async () => {
      const customer = found(await col("customers").findOne({ _id: input.customerId, deletedAt: null }), "Customer");
      const gstRate = input.gstRate ?? "12";
      const lines: { tripId: string | null; description: string; hsnSac: string; quantity: string; unit: string; rate: string; discount: string; gstRate: string }[] = [];
      if (input.tripIds?.length) {
        const rows = await col("trips").find({ _id: { $in: input.tripIds }, deletedAt: null }).toArray();
        if (rows.length !== new Set(input.tripIds).size) throw Errors.validation([{ path: "tripIds", message: "Some trips were not found" }]);
        const billed = await this.billedTrips(input.tripIds);
        for (const t of rows) {
          if (t.status !== "completed") throw Errors.validation([{ path: "tripIds", message: `${t.code} is not completed` }]);
          if (t.customerId !== customer._id) throw Errors.validation([{ path: "tripIds", message: `${t.code} is for another customer` }]);
          if (billed.has(t._id)) throw Errors.conflict(`${t.code} is already on another invoice.`);
          if (!t.incomeAmount || !isPositive(t.incomeAmount)) throw Errors.validation([{ path: "tripIds", message: `${t.code} has no income to bill` }]);
        }
        const tz = (await tenantSettings()).timezone;
        const ends = await col("trip_stops").find({ tripId: { $in: input.tripIds } }, { sort: { seq: 1 }, projection: { tripId: 1, seq: 1, name: 1 } }).toArray();
        const time = (d: unknown) => (d instanceof Date ? d.getTime() : 0);
        for (const t of rows.sort((a, b) => time(a.completedAt) - time(b.completedAt))) {
          const stops = ends.filter((s) => s.tripId === t._id);
          const completedAt = t.completedAt as Date | null;
          lines.push({
            tripId: t._id,
            description: `Freight ${t.code}${t.lrNumber ? ` (LR ${t.lrNumber})` : ""}: ${stops[0]?.name ?? ""} → ${stops[stops.length - 1]?.name ?? ""}, ${completedAt ? todayIn(tz, completedAt) : ""}${t.actualDistanceKm ? `, ${t.actualDistanceKm} km` : ""}`,
            hsnSac: "9965",
            quantity: "1",
            unit: "trip",
            rate: t.incomeAmount as string,
            discount: "0.00",
            gstRate,
          });
        }
      }
      for (const l of input.lines ?? []) {
        lines.push({ tripId: l.tripId ?? null, description: l.description, hsnSac: l.hsnSac ?? "9965", quantity: l.quantity, unit: l.unit ?? "nos", rate: l.rate, discount: l.discount ?? "0.00", gstRate: l.gstRate });
      }
      if (!lines.length) throw Errors.validation([{ path: "lines", message: "Add at least one trip or line" }]);
      await this.claimTrips(id, customer._id as string, lines.map((l) => l.tripId).filter((t): t is string => !!t));
      const branch = await this.sellerBranch(input.branchId ?? null);
      const placeOfSupply = input.placeOfSupply ?? gstinState(customer.gstin);
      const taxType = taxTypeFor((branch?.gstin as string | null | undefined) ?? null, placeOfSupply);
      const totals = invoiceTotals(lines, taxType);
      await col("invoices").insertOne({
        id,
        tenantId: actor.tenantId!,
        branchId: branch?._id ?? null,
        customerId: customer._id,
        number: null,
        invoiceDate: input.invoiceDate,
        dueDate: input.dueDate ?? addDays(input.invoiceDate, customer.paymentTermsDays ?? 30),
        supplierGstin: branch?.gstin ?? null,
        customerGstin: customer.gstin ?? null,
        placeOfSupply,
        taxType,
        ...totals,
        notes: input.notes ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
      // numeric columns keep their scale: quantity (12,3), rate/amount/discount/tax (14,2), gst_rate (5,2)
      await col("invoice_lines").insertMany(
        lines.map((l, seq) => {
          const { taxable: _t, ...t } = lineTotals(l);
          return { id: uuidv7(), tenantId: actor.tenantId!, invoiceId: id, seq, ...l, quantity: fixed(l.quantity, 3), rate: fixed(l.rate), gstRate: fixed(l.gstRate), ...t };
        }),
      );
      await auditService.record({ action: "invoice.created", entityType: "invoice", entityId: id, after: { customerId: customer._id, total: totals.total, lines: lines.length } });
    });
    return this.getInvoice(id);
  }

  /** Issue: assign the next number of the financial year; the invoice can no longer change (cancel instead). */
  async issueInvoice(actor: AuthContext, id: string, version: number): Promise<InvoiceDetail> {
    await tx(async () => {
      const inv = await this.lockInvoice(id);
      assertVersion(asVersioned(inv), version);
      if (inv.status !== "draft") throw Errors.conflict("Only a draft invoice can be issued.");
      await assertOpenPeriod(actor.tenantId!, inv.invoiceDate);
      const fy = invoiceNumber(inv.invoiceDate, 0).split("/")[1]!;
      const n = await nextTenantCounter(actor.tenantId!, `invoice:${fy}`);
      const number = invoiceNumber(inv.invoiceDate, n);
      await col("invoices").updateOne({ _id: id }, { $set: { status: "issued", number, issuedAt: new Date(), updatedBy: actor.userId }, $inc: bumpVersion });
      await tripBillingService.invoiceIssued(id, { number, invoiceDate: inv.invoiceDate, dueDate: inv.dueDate });
      await auditService.record({ action: "invoice.issued", entityType: "invoice", entityId: id, after: { number, total: inv.total } });
      await eventsService.emit({ type: "invoice.issued", aggregateType: "invoice", aggregateId: id, payload: { invoiceId: id, number, total: inv.total, customerId: inv.customerId } });
    });
    return this.getInvoice(id);
  }

  async cancelInvoice(actor: AuthContext, id: string, input: { reason?: string | null; version: number }): Promise<InvoiceDetail> {
    if (!input.reason?.trim()) throw Errors.validation([{ path: "reason", message: "Give a reason" }]);
    await tx(async () => {
      const inv = await this.lockInvoice(id);
      assertVersion(asVersioned(inv), input.version);
      if (inv.status === "cancelled") throw Errors.conflict("The invoice is already cancelled.");
      if (isPositive(inv.paid)) throw Errors.conflict("Payments were received against this invoice. Issue a credit note instead (not yet available).");
      await col("invoices").updateOne({ _id: id }, { $set: { status: "cancelled", cancelledAt: new Date(), cancelReason: input.reason!, updatedBy: actor.userId }, $inc: bumpVersion });
      // A cancelled invoice frees its trips for a new one.
      await tripBillingService.invoiceCancelled(id);
      await col("trips").updateMany({ invoiceId: id }, { $set: { invoiceId: null } });
      await auditService.record({ action: "invoice.cancelled", entityType: "invoice", entityId: id, after: { reason: input.reason } });
    });
    return this.getInvoice(id);
  }

  /** Completed trips of a customer with income, not yet on a (non-cancelled) invoice. */
  async unbilledTrips(customerId: string): Promise<{ id: string; code: string; completedAt: string | null; incomeAmount: string | null; lrNumber: string | null }[]> {
    const LIMIT = 500;
    // Trips on a live invoice carry its id (cleared when it is cancelled), so `invoiceId: null` skips
    // them in the query; a missing field also matches, so trips from before that field still come
    // through and are checked against the invoice lines, one batch at a time, until LIMIT are found.
    // A trip finance marked Billed or Paid by hand was billed outside VMS and is not offered.
    const cursor = await col("trips")
      .find(
        { customerId, status: "completed", deletedAt: null, invoiceId: null, "billing.status": { $nin: MANUALLY_SETTLED }, $expr: { $gt: [{ $toDecimal: "$incomeAmount" }, 0] } },
        { sort: { completedAt: 1, _id: 1 }, projection: { _id: 1, code: 1, completedAt: 1, incomeAmount: 1, lrNumber: 1 }, batchSize: LIMIT },
      )
      .cursor();
    const out: Doc[] = [];
    try {
      let batch: Doc[] = [];
      const flush = async () => {
        const billed = await this.billedTrips(batch.map((t) => t._id));
        for (const t of batch) if (!billed.has(t._id) && out.length < LIMIT) out.push(t);
        batch = [];
      };
      for await (const t of cursor) {
        batch.push(t);
        if (batch.length === LIMIT) await flush();
        if (out.length >= LIMIT) break;
      }
      if (batch.length && out.length < LIMIT) await flush();
    } finally {
      await cursor.close();
    }
    return out.map((r) => ({ id: r._id, code: r.code, completedAt: (r.completedAt as Date | null)?.toISOString() ?? null, incomeAmount: r.incomeAmount ?? null, lrNumber: r.lrNumber ?? null }));
  }

  // ── bills ──

  async listBills(q: { supplierId?: string; status?: string; cursor?: string; limit: number }): Promise<Page<BillItem>> {
    const filters: Filter<Doc>[] = [{ deletedAt: null }];
    if (q.supplierId) filters.push({ supplierId: q.supplierId });
    if (q.status === "outstanding") filters.push({ status: { $in: ["approved", "partially_paid"] } });
    else if (q.status) filters.push({ status: q.status });
    if (q.cursor) filters.push(beforeCursor("billDate", q.cursor));
    const rows = await col("bills")
      .find({ $and: filters }, { sort: { billDate: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.billItems(page), nextCursor: rows.length > q.limit && last ? `${last.billDate}|${last._id}` : null };
  }

  async createBill(actor: AuthContext, input: BillInput): Promise<BillItem> {
    const id = uuidv7();
    await tx(async () => {
      const supplier = found(await col("suppliers").findOne({ _id: input.supplierId, deletedAt: null }), "Supplier");
      const cat = found(await col("finance_categories").findOne({ _id: input.categoryId }), "Category");
      if (cat.kind !== "expense") throw Errors.validation([{ path: "categoryId", message: "Choose an expense category" }]);
      if (input.vehicleId) {
        const v = await col("vehicles").findOne({ _id: input.vehicleId }, { projection: { vendorId: 1 } });
        if (!v || v.vendorId !== input.vendorId) throw Errors.validation([{ path: "vehicleId", message: "The vehicle must belong to the vendor" }]);
      }
      const amount = fixed(input.amount);
      const tax = fixed(input.taxAmount ?? "0.00");
      const duplicate = () => Errors.conflict(`Bill ${input.billNumber} from ${supplier.name} is already recorded.`);
      // bills_supplier_number_uq spans the tenant (not only the caller's vendors), like the old index.
      // Checked first because a duplicate-key error aborts the MongoDB transaction.
      if (await sys("bills").findOne({ tenantId: actor.tenantId!, supplierId: supplier._id, billNumber: input.billNumber, activeNumber: true }, { projection: { _id: 1 } })) throw duplicate();
      try {
        await col("bills").insertOne({
          id,
          tenantId: actor.tenantId!,
          vendorId: input.vendorId,
          supplierId: supplier._id,
          vehicleId: input.vehicleId ?? null,
          categoryId: cat._id,
          billNumber: input.billNumber,
          billDate: input.billDate,
          dueDate: input.dueDate ?? addDays(input.billDate, 30),
          amount,
          taxAmount: tax,
          total: addAmounts(amount, tax),
          fileId: input.fileId ?? null,
          description: input.description ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
          activeNumber: true,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw duplicate();
        throw err;
      }
      await auditService.record({ action: "bill.created", entityType: "bill", entityId: id, after: { supplierId: supplier._id, billNumber: input.billNumber, total: addAmounts(amount, tax) } });
    });
    return (await this.billItems([await this.lockBill(id)]))[0]!;
  }

  /** Approving a bill posts its expense (amount before tax: input GST is claimed separately). */
  async approveBill(actor: AuthContext, id: string, version: number): Promise<BillItem> {
    await tx(async () => {
      const b = await this.lockBill(id);
      assertVersion(asVersioned(b), version);
      if (b.status !== "draft") throw Errors.conflict("Only a draft bill can be approved.");
      const cat = (await col("finance_categories").findOne({ _id: b.categoryId }, { projection: { code: 1 } }))!;
      await col("bills").updateOne({ _id: id }, { $set: { status: "approved", approvedBy: actor.userId, approvedAt: new Date() }, $inc: bumpVersion });
      await postAutomatic({
        tenantId: b.tenantId,
        vendorId: b.vendorId,
        kind: "expense",
        categoryCode: cat.code,
        source: "bill",
        sourceId: b._id,
        at: new Date(`${b.billDate}T06:30:00Z`),
        amount: b.amount,
        taxAmount: b.taxAmount,
        total: b.total,
        vehicleId: b.vehicleId ?? null,
        supplierId: b.supplierId,
        reference: b.billNumber,
        description: b.description ?? null,
      });
      await auditService.record({ action: "bill.approved", entityType: "bill", entityId: id, after: { total: b.total } });
    });
    return (await this.billItems([await this.lockBill(id)]))[0]!;
  }

  async cancelBill(actor: AuthContext, id: string, version: number): Promise<BillItem> {
    await tx(async () => {
      const b = await this.lockBill(id);
      assertVersion(asVersioned(b), version);
      if (b.status === "cancelled") throw Errors.conflict("The bill is already cancelled.");
      if (isPositive(b.paid)) throw Errors.conflict("The bill has payments. It cannot be cancelled.");
      if (b.status === "approved") {
        // Its expense was posted: reverse it.
        const entry = await col("finance_entries").findOne({ source: "bill", sourceId: b._id, reversesId: null, reversedById: null });
        if (entry) {
          const reversalId = uuidv7();
          const settings = await tenantSettings();
          const until = await closedUntil(actor.tenantId!);
          const now = new Date();
          await col("finance_entries").insertOne({
            ...entry,
            _id: reversalId,
            id: reversalId,
            entryDate: until && entry.entryDate <= until ? settings.today : entry.entryDate,
            amount: subtractAmounts("0.00", entry.amount),
            taxAmount: subtractAmounts("0.00", entry.taxAmount),
            total: subtractAmounts("0.00", entry.total),
            description: `Reversal: bill ${b.billNumber} cancelled`,
            reversesId: entry._id,
            reversedById: null,
            postedBy: actor.userId,
            postedAt: now,
            createdBy: actor.userId,
            createdAt: now,
            updatedAt: now,
            version: 1,
          });
          await col("finance_entries").updateOne({ _id: entry._id }, { $set: { reversedById: reversalId } });
        }
      }
      await col("bills").updateOne({ _id: id }, { $set: { status: "cancelled", activeNumber: false }, $inc: bumpVersion });
      await auditService.record({ action: "bill.cancelled", entityType: "bill", entityId: id });
    });
    return (await this.billItems([await this.lockBill(id)]))[0]!;
  }

  // ── payments ──

  async listPayments(q: { direction?: string; customerId?: string; from?: string; to?: string; cursor?: string; limit: number }): Promise<Page<PaymentItem>> {
    const filters: Filter<Doc>[] = [];
    if (q.direction) filters.push({ direction: q.direction });
    if (q.customerId) filters.push({ customerId: q.customerId });
    if (q.from) filters.push({ paymentDate: { $gte: q.from } });
    if (q.to) filters.push({ paymentDate: { $lte: q.to } });
    if (q.cursor) filters.push(beforeCursor("paymentDate", q.cursor));
    const rows = await col("payments")
      .find(filters.length ? { $and: filters } : {}, { sort: { paymentDate: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await this.paymentItems(page), nextCursor: rows.length > q.limit && last ? `${last.paymentDate}|${last._id}` : null };
  }

  /** Record money received or paid and apply it to invoices / bills; any rest stays as an advance. */
  async createPayment(actor: AuthContext, input: PaymentInput): Promise<PaymentItem> {
    const id = uuidv7();
    await tx(async () => {
      const received = input.direction === "received";
      const partyId = received ? input.customerId : input.supplierId;
      if (!partyId) throw Errors.validation([{ path: received ? "customerId" : "supplierId", message: "Choose who paid or was paid" }]);
      if (received) found(await col("customers").findOne({ _id: partyId }, { projection: { _id: 1 } }), "Customer");
      else found(await col("suppliers").findOne({ _id: partyId }, { projection: { _id: 1 } }), "Supplier");
      let allocated = "0.00";
      for (const a of input.allocations) allocated = addAmounts(allocated, a.amount);
      if (cmp(allocated, input.amount) > 0) throw Errors.validation([{ path: "allocations", message: "Allocations exceed the payment" }]);
      await col("payments").insertOne({
        id,
        tenantId: actor.tenantId!,
        direction: input.direction,
        customerId: received ? partyId : null,
        supplierId: received ? null : partyId,
        paymentDate: input.paymentDate,
        amount: fixed(input.amount),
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
          const inv = await this.lockInvoice(a.invoiceId);
          if (inv.customerId !== partyId) throw Errors.validation([{ path: `allocations.${i}`, message: "The invoice is for another customer" }]);
          if (!["issued", "partially_paid"].includes(inv.status)) throw Errors.validation([{ path: `allocations.${i}`, message: `Invoice ${inv.number ?? "draft"} is not open for payment` }]);
          const paid = addAmounts(inv.paid, a.amount);
          if (cmp(paid, inv.total) > 0) throw Errors.validation([{ path: `allocations.${i}`, message: `More than the balance of ${inv.number}` }]);
          await col("invoices").updateOne({ _id: inv._id }, { $set: { paid, status: paymentStatus(inv.total, paid) === "paid" ? "paid" : "partially_paid" }, $inc: bumpVersion });
          if (paymentStatus(inv.total, paid) === "paid") await tripBillingService.invoicePaid(inv._id as string, input.paymentDate);
          else await tripBillingService.invoicePartPaid(inv._id as string, paid, inv.total);
        } else {
          if (!a.billId || a.invoiceId) throw Errors.validation([{ path: `allocations.${i}`, message: "Apply payments to bills" }]);
          const b = await this.lockBill(a.billId);
          if (b.supplierId !== partyId) throw Errors.validation([{ path: `allocations.${i}`, message: "The bill is from another supplier" }]);
          if (!["approved", "partially_paid"].includes(b.status)) throw Errors.validation([{ path: `allocations.${i}`, message: `Bill ${b.billNumber} is not approved` }]);
          const paid = addAmounts(b.paid, a.amount);
          if (cmp(paid, b.total) > 0) throw Errors.validation([{ path: `allocations.${i}`, message: `More than the balance of bill ${b.billNumber}` }]);
          await col("bills").updateOne({ _id: b._id }, { $set: { paid, status: paymentStatus(b.total, paid) === "paid" ? "paid" : "partially_paid" }, $inc: bumpVersion });
        }
        await col("payment_allocations").insertOne({ id: uuidv7(), tenantId: actor.tenantId!, paymentId: id, invoiceId: a.invoiceId ?? null, billId: a.billId ?? null, amount: fixed(a.amount) });
      }
      await auditService.record({ action: received ? "payment.received" : "payment.made", entityType: "payment", entityId: id, after: { amount: input.amount, allocations: input.allocations.length } });
      await eventsService.emit({ type: received ? "payment.received" : "payment.made", aggregateType: "payment", aggregateId: id, payload: { paymentId: id, amount: input.amount } });
    });
    return (await this.paymentItems([found(await col("payments").findOne({ _id: id }), "Payment")]))[0]!;
  }

  // ── summary ──

  async summary(actor: AuthContext, q: { from?: string; to?: string }): Promise<FinanceSummary> {
    const settings = await tenantSettings();
    const today = settings.today;
    const from = q.from ?? `${today.slice(0, 7)}-01`;
    const to = q.to ?? today;
    type Open = { id: string; partyId: string; name: string; due: string; total: string; paid: string };
    // open invoices inner join customers / open bills inner join suppliers
    const openInvoiceRows = await col("invoices").find({ status: { $in: ["issued", "partially_paid"] }, deletedAt: null }, { projection: { _id: 1, customerId: 1, dueDate: 1, total: 1, paid: 1 } }).toArray();
    const custNames = new Map(
      (await col("customers").find({ _id: { $in: [...new Set(openInvoiceRows.map((r) => r.customerId as string))] } }, { projection: { _id: 1, name: 1 } }).toArray()).map((c) => [c._id, c.name as string]),
    );
    const openInvoices: Open[] = openInvoiceRows.filter((r) => custNames.has(r.customerId)).map((r) => ({ id: r._id, partyId: r.customerId, name: custNames.get(r.customerId)!, due: r.dueDate, total: r.total, paid: r.paid }));
    const openBillRows = await col("bills").find({ status: { $in: ["approved", "partially_paid"] }, deletedAt: null }, { projection: { _id: 1, supplierId: 1, dueDate: 1, total: 1, paid: 1 } }).toArray();
    const supNames = new Map(
      (await col("suppliers").find({ _id: { $in: [...new Set(openBillRows.map((r) => r.supplierId as string))] } }, { projection: { _id: 1, name: 1 } }).toArray()).map((s) => [s._id, s.name as string]),
    );
    const openBills: Open[] = openBillRows.filter((r) => supNames.has(r.supplierId)).map((r) => ({ id: r._id, partyId: r.supplierId, name: supNames.get(r.supplierId)!, due: r.dueDate, total: r.total, paid: r.paid }));
    const ageing = (docs: Open[]) => {
      const b = { current: "0.00", d1_30: "0.00", d31_60: "0.00", d61_90: "0.00", d90plus: "0.00", total: "0.00" };
      const byParty = new Map<string, { id: string; name: string; balance: string }>();
      for (const d of docs) {
        const balance = subtractAmounts(d.total, d.paid);
        const key = { current: "current", "1-30": "d1_30", "31-60": "d31_60", "61-90": "d61_90", "90+": "d90plus" }[ageBucket(d.due, today)] as keyof typeof b;
        b[key] = addAmounts(b[key], balance);
        b.total = addAmounts(b.total, balance);
        const p = byParty.get(d.partyId) ?? { id: d.partyId, name: d.name, balance: "0.00" };
        p.balance = addAmounts(p.balance, balance);
        byParty.set(d.partyId, p);
      }
      return { ...b, top: [...byParty.values()].sort((x, y) => cmp(y.balance, x.balance)).slice(0, 5) };
    };

    // GST output: invoices that are neither draft nor cancelled, dated in the period.
    const taxedInvoices = { status: { $nin: ["draft", "cancelled"] }, invoiceDate: { $gte: from, $lte: to } };
    const taxedIds = (await col("invoices").find(taxedInvoices, { projection: { _id: 1 } }).toArray()).map((r) => r._id);
    const gstRows = taxedIds.length
      ? (
          await col("invoice_lines").aggregate([
            { $match: { invoiceId: { $in: taxedIds } } },
            {
              $group: {
                _id: { $toDecimal: "$gstRate" },
                taxable: { $sum: { $subtract: [{ $toDecimal: "$amount" }, { $toDecimal: "$discount" }] } },
                tax: { $sum: { $toDecimal: "$taxAmount" } },
              },
            },
          ])
        ).map((r) => ({ rate: decOut(r._id), taxable: decOut(r.taxable), tax: decOut(r.tax) }))
      : [];
    const inputTaxRows = await col("bills").aggregate([
      { $match: { status: { $nin: ["draft", "cancelled"] }, billDate: { $gte: from, $lte: to }, deletedAt: null } },
      { $group: { _id: null, tax: { $sum: { $toDecimal: "$taxAmount" } } } },
    ]);
    const inputTax = decOut(inputTaxRows[0]?.tax);
    const cashRows = (
      await col("payments").aggregate([
        { $match: { paymentDate: { $gte: addDays(today, -180) } } },
        { $group: { _id: { month: { $substrCP: ["$paymentDate", 0, 7] }, direction: "$direction" }, amount: { $sum: { $toDecimal: "$amount" } } } },
        { $sort: { "_id.month": 1 } },
      ])
    ).map((r) => ({ month: r._id.month as string, direction: r._id.direction as string, amount: decOut(r.amount) }));
    const pending = await col("finance_entries").countDocuments({ status: "submitted", deletedAt: null });
    const unbilledCandidates = (
      await col("trips")
        .find({ status: "completed", deletedAt: null, customerId: { $ne: null }, "billing.status": { $nin: MANUALLY_SETTLED }, $expr: { $gt: [{ $toDecimal: "$incomeAmount" }, 0] } }, { projection: { _id: 1 } })
        .toArray()
    ).map((t) => t._id);
    const billedSet = await this.billedTrips(unbilledCandidates);
    const unbilled = unbilledCandidates.filter((t) => !billedSet.has(t)).length;
    const outputRows = await col("invoices").aggregate([
      { $match: taxedInvoices },
      { $group: { _id: null, cgst: { $sum: { $toDecimal: "$cgst" } }, sgst: { $sum: { $toDecimal: "$sgst" } }, igst: { $sum: { $toDecimal: "$igst" } } } },
    ]);
    const o = { cgst: decOut(outputRows[0]?.cgst), sgst: decOut(outputRows[0]?.sgst), igst: decOut(outputRows[0]?.igst) };
    const outputTotal = addAmounts(o.cgst, o.sgst, o.igst);
    const months = new Map<string, { received: string; paid: string }>();
    for (const r of cashRows) {
      const m = months.get(r.month) ?? { received: "0.00", paid: "0.00" };
      if (r.direction === "received") m.received = addAmounts(m.received, r.amount);
      else m.paid = addAmounts(m.paid, r.amount);
      months.set(r.month, m);
    }
    return {
      receivables: ageing(openInvoices),
      payables: ageing(openBills),
      gst: {
        from,
        to,
        outputCgst: addAmounts(o.cgst),
        outputSgst: addAmounts(o.sgst),
        outputIgst: addAmounts(o.igst),
        inputTax: addAmounts(inputTax),
        net: subtractAmounts(outputTotal, addAmounts(inputTax)),
        byRate: gstRows.sort((a, b) => cmp(a.rate, b.rate)),
      },
      cashflow: [...months.entries()].map(([month, v]) => ({ month, ...v, net: subtractAmounts(v.received, v.paid) })),
      pendingApproval: pending,
      unbilledTrips: unbilled,
      closedUntil: await closedUntil(actor.tenantId!),
    };
  }

  // ── internals ──

  /**
   * Marks each trip as on this invoice, in the invoice's transaction. The write only matches a
   * completed trip of this customer that is on no invoice, so of two invoices saved at once for
   * one trip exactly one succeeds (the other's transaction conflicts and fails).
   */
  private async claimTrips(invoiceId: string, customerId: string, tripIds: string[]): Promise<void> {
    const seen = new Set<string>();
    for (const tripId of tripIds) {
      if (seen.has(tripId)) throw Errors.validation([{ path: "lines", message: "A trip appears twice on this invoice" }]);
      seen.add(tripId);
    }
    const billed = await this.billedTrips([...seen]);
    for (const tripId of seen) {
      const res = billed.has(tripId)
        ? { matchedCount: 0 }
        : await col("trips").updateOne(
            { _id: tripId, deletedAt: null, status: "completed", customerId, invoiceId: null, "billing.status": { $nin: MANUALLY_SETTLED } },
            { $set: { invoiceId } },
          );
      if (res.matchedCount) continue;
      const trip = await col("trips").findOne({ _id: tripId }, { projection: { code: 1, status: 1, customerId: 1, invoiceId: 1, deletedAt: 1, billing: 1 } });
      if (!trip || trip.deletedAt) throw Errors.validation([{ path: "lines", message: "A trip on this invoice was not found" }]);
      if (trip.status !== "completed") throw Errors.validation([{ path: "lines", message: `${trip.code} is not completed` }]);
      if (trip.customerId !== customerId) throw Errors.validation([{ path: "lines", message: `${trip.code} is for another customer` }]);
      const manual = (trip.billing as StoredBilling | null | undefined)?.status;
      if (!trip.invoiceId && manual && MANUALLY_SETTLED.includes(manual)) {
        throw Errors.conflict(`${trip.code} is already marked ${manual === "paid" ? "Paid" : "Billed"} by finance, so it cannot go on a VMS invoice.`);
      }
      const other = trip.invoiceId ? await col("invoices").findOne({ _id: trip.invoiceId }, { projection: { number: 1 } }) : null;
      throw Errors.conflict(`${trip.code} is already on ${other?.number ? `invoice ${other.number}` : "another invoice"}.`);
    }
  }

  /** Trips already on a non-cancelled invoice (the old NOT EXISTS (invoice_lines join invoices) check). */
  private async billedTrips(tripIds: string[]): Promise<Set<string>> {
    if (!tripIds.length) return new Set();
    const lines = await col("invoice_lines").find({ tripId: { $in: tripIds } }, { projection: { tripId: 1, invoiceId: 1 } }).toArray();
    if (!lines.length) return new Set();
    const live = new Set(
      (await col("invoices").find({ _id: { $in: [...new Set(lines.map((l) => l.invoiceId as string))] }, status: { $ne: "cancelled" } }, { projection: { _id: 1 } }).toArray()).map((i) => i._id),
    );
    return new Set(lines.filter((l) => live.has(l.invoiceId)).map((l) => l.tripId as string));
  }

  /** The issuing branch: the one given, else the first with a GSTIN. */
  private async sellerBranch(branchId: string | null): Promise<Doc | null> {
    if (branchId) return found(await col("branches").findOne({ _id: branchId }), "Branch");
    return (await col("branches").find({ deletedAt: null, gstin: { $ne: null } }, { sort: { code: 1 }, limit: 1 }).toArray())[0] ?? null;
  }

  private async lockInvoice(id: string): Promise<InvoiceRow> {
    return found(await col("invoices").findOne({ _id: id, deletedAt: null }), "Invoice");
  }

  private async lockBill(id: string): Promise<BillRow> {
    return found(await col("bills").findOne({ _id: id, deletedAt: null }), "Bill");
  }

  private async invoiceItems(rows: InvoiceRow[]): Promise<InvoiceItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings();
    const custs = await col("customers").find({ _id: { $in: [...new Set(rows.map((r) => r.customerId as string))] } }, { projection: { _id: 1, name: 1, gstin: 1 } }).toArray();
    return rows.map((r) => {
      const c = custs.find((x) => x._id === r.customerId);
      const open = ["issued", "partially_paid"].includes(r.status);
      return {
        id: r._id,
        number: r.number ?? null,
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

  private async billItems(rows: BillRow[]): Promise<BillItem[]> {
    if (!rows.length) return [];
    const settings = await tenantSettings();
    const pick = (f: (r: BillRow) => string | null) => [...new Set(rows.map(f).filter((x): x is string => !!x))];
    const sups = await col("suppliers").find({ _id: { $in: pick((r) => r.supplierId) } }, { projection: { _id: 1, name: 1 } }).toArray();
    const vens = await col("vendors").find({ _id: { $in: pick((r) => r.vendorId) } }, { projection: { _id: 1, name: 1 } }).toArray();
    const vehs = await col("vehicles").find({ _id: { $in: pick((r) => r.vehicleId) } }, { projection: { _id: 1, registrationNumber: 1 } }).toArray();
    const cats = await col("finance_categories").find({ _id: { $in: pick((r) => r.categoryId) } }, { projection: { _id: 1, name: 1 } }).toArray();
    const fs = await col("files").find({ _id: { $in: pick((r) => r.fileId) } }, { projection: { _id: 1, fileName: 1 } }).toArray();
    return rows.map((r) => {
      const v = vehs.find((x) => x._id === r.vehicleId);
      const f = fs.find((x) => x._id === r.fileId);
      const open = ["approved", "partially_paid"].includes(r.status);
      return {
        id: r._id,
        supplier: { id: r.supplierId, name: sups.find((x) => x._id === r.supplierId)?.name ?? "—" },
        vendor: { id: r.vendorId, name: vens.find((x) => x._id === r.vendorId)?.name ?? "—" },
        vehicle: v ? { id: v._id, registrationNumber: v.registrationNumber } : null,
        category: { id: r.categoryId, name: cats.find((x) => x._id === r.categoryId)?.name ?? "—" },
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
        file: f ? { id: f._id, fileName: f.fileName } : null,
        description: r.description ?? null,
        version: r.version,
      };
    });
  }

  private async paymentItems(rows: Doc[]): Promise<PaymentItem[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r._id);
    const custs = await col("customers").find({ _id: { $in: rows.map((r) => r.customerId as string | null).filter((x): x is string => !!x) } }, { projection: { _id: 1, name: 1 } }).toArray();
    const sups = await col("suppliers").find({ _id: { $in: rows.map((r) => r.supplierId as string | null).filter((x): x is string => !!x) } }, { projection: { _id: 1, name: 1 } }).toArray();
    // payment_allocations left join invoices / bills (under the caller's scope)
    const allocs = await col("payment_allocations").find({ paymentId: { $in: ids } }).toArray();
    const invIds = [...new Set(allocs.map((a) => a.invoiceId as string | null).filter((x): x is string => !!x))];
    const billIds = [...new Set(allocs.map((a) => a.billId as string | null).filter((x): x is string => !!x))];
    const invNo = new Map((invIds.length ? await col("invoices").find({ _id: { $in: invIds } }, { projection: { _id: 1, number: 1 } }).toArray() : []).map((i) => [i._id, (i.number ?? null) as string | null]));
    const billNo = new Map((billIds.length ? await col("bills").find({ _id: { $in: billIds } }, { projection: { _id: 1, billNumber: 1 } }).toArray() : []).map((b) => [b._id, b.billNumber as string]));
    return rows.map((r) => {
      const party = r.direction === "received" ? custs.find((c) => c._id === r.customerId) : sups.find((s) => s._id === r.supplierId);
      return {
        id: r._id,
        direction: r.direction as PaymentItem["direction"],
        party: { id: (r.customerId ?? r.supplierId)!, name: party?.name ?? "—" },
        paymentDate: r.paymentDate,
        amount: r.amount,
        unallocated: r.unallocated,
        mode: r.mode as PaymentItem["mode"],
        reference: r.reference ?? null,
        notes: r.notes ?? null,
        allocations: allocs
          .filter((a) => a.paymentId === r._id)
          .map((a) => ({ documentId: (a.invoiceId ?? a.billId)!, number: (a.invoiceId ? invNo.get(a.invoiceId) : undefined) ?? (a.billId ? billNo.get(a.billId) : undefined) ?? "—", amount: a.amount })),
        createdAt: (r.createdAt as Date).toISOString(),
      };
    });
  }
}

export const billingService = new BillingService();
