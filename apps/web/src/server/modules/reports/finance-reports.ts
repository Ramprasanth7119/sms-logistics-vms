import "server-only";
import { ADVANCE_TYPE_LABELS, type AdvanceType, type ReportColumn, type ReportQuery } from "@vms/contracts";
import { addAmounts, subtractAmounts } from "@vms/domain";
import type { Filter } from "mongodb";
import { col, type Doc } from "@/server/core/mongo";
import type { AdvanceRow } from "@/server/modules/advances/collections";
import { advancesService } from "@/server/modules/advances/advances.service";
import { collectionsIn, ledgerTotals } from "@/server/modules/finance/overview";
import { idsOf, lookup } from "./shared";

/**
 * Finance-portal reports: advances with their payment status, pending vs paid, per driver / payee,
 * and the monthly summary. Amounts are exact decimal strings; a missing amount stays empty, never 0.
 */

type Row = Record<string, string | number | null>;
interface Built {
  columns: ReportColumn[];
  rows: Row[];
  totals?: Row | null;
  links?: (string | null)[];
}
const column = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });

/** Payment status as finance reads it: requested = Pending (not paid yet). */
export const PAYMENT_STATUS_LABEL: Record<string, string> = { requested: "Pending", paid: "Paid", rejected: "Rejected", cancelled: "Cancelled" };
const STATUS_ORDER = ["requested", "paid", "rejected", "cancelled"];
const sum = (rows: Row[], key: string) => addAmounts(...rows.map((r) => (r[key] === null || r[key] === undefined ? null : String(r[key]))));
const money = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(String(v)).toFixed(2));

async function advanceRows(q: ReportQuery, from: string, to: string): Promise<AdvanceRow[]> {
  const filter: Filter<Doc> = { deletedAt: null, requestDate: { $gte: from, $lte: to } };
  if (q.vendorId) filter.vendorId = q.vendorId;
  if (q.vehicleId) filter.vehicleId = q.vehicleId;
  if (q.driverId) filter.driverId = q.driverId;
  // the status filter takes the finance words too ("pending" = requested)
  if (q.status) filter.status = q.status === "pending" ? "requested" : q.status;
  if (q.category) filter.type = q.category;
  return (await col("driver_advances").find(filter, { sort: { requestDate: 1, code: 1 } }).toArray()) as unknown as AdvanceRow[];
}

export async function buildFinanceReport(key: "advances" | "advance_status" | "driver_payments" | "monthly_finance", q: ReportQuery, from: string, to: string): Promise<Built> {
  switch (key) {
    case "advances": {
      const list = await advanceRows(q, from, to);
      const settings = await advancesService.settings();
      const [vehicles, drivers, trips] = await Promise.all([
        lookup("vehicles", idsOf(list, "vehicleId"), { registrationNumber: 1 }),
        lookup("drivers", idsOf(list, "driverId"), { name: 1, phone: 1 }),
        lookup("trips", idsOf(list, "tripId"), { code: 1 }),
      ]);
      const rows: Row[] = list.map((a) => {
        const d = a.driverId ? drivers.get(String(a.driverId)) : undefined;
        const balance = advancesService.balanceOf(a, settings);
        return {
          date: a.requestDate,
          code: a.code,
          vehicle: (a.vehicleId && (vehicles.get(String(a.vehicleId))?.registrationNumber as string)) || null,
          payee: (d?.name as string | undefined) ?? a.payeeName ?? null,
          phone: (d?.phone as string | undefined) ?? null,
          type: ADVANCE_TYPE_LABELS[a.type as AdvanceType] ?? a.type,
          trip: (a.tripId && (trips.get(String(a.tripId))?.code as string)) || null,
          amount: money(a.amount),
          status: PAYMENT_STATUS_LABEL[a.status] ?? a.status,
          paidOn: a.paidOn ?? null,
          reference: a.paymentReference ?? null,
          outstanding: balance?.tracked ? money(balance.outstanding) : null,
        };
      });
      return {
        columns: [
          column("date", "Requested", "date"),
          column("code", "Advance"),
          column("vehicle", "Vehicle"),
          column("payee", "Driver / payee"),
          column("phone", "Phone"),
          column("type", "Type"),
          column("trip", "Trip"),
          column("amount", "Amount", "money"),
          column("status", "Payment status"),
          column("paidOn", "Paid on", "date"),
          column("reference", "UTR / reference"),
          column("outstanding", "To settle", "money"),
        ],
        rows,
        totals: rows.length ? { amount: sum(rows, "amount"), outstanding: sum(rows, "outstanding") } : null,
        links: list.map((a) => `/advances?advance=${a._id}`),
      };
    }
    case "advance_status": {
      const list = await advanceRows({ ...q, status: undefined, category: undefined }, from, to);
      const groups = new Map<string, { status: string; type: string; count: number; amount: string }>();
      for (const a of list) {
        const k = `${a.status}|${a.type}`;
        const g = groups.get(k) ?? { status: a.status, type: a.type, count: 0, amount: "0.00" };
        g.count += 1;
        g.amount = addAmounts(g.amount, String(a.amount));
        groups.set(k, g);
      }
      const rows: Row[] = [...groups.values()]
        .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.type.localeCompare(b.type))
        .map((g) => ({ status: PAYMENT_STATUS_LABEL[g.status] ?? g.status, type: ADVANCE_TYPE_LABELS[g.type as AdvanceType] ?? g.type, count: g.count, amount: g.amount }));
      return {
        columns: [column("status", "Payment status"), column("type", "Type"), column("count", "Advances", "number"), column("amount", "Amount", "money")],
        rows,
        totals: rows.length ? { count: rows.reduce((s, r) => s + Number(r.count), 0), amount: sum(rows, "amount") } : null,
      };
    }
    case "driver_payments": {
      const list = (await advanceRows({ ...q, status: undefined, category: undefined }, from, to)).filter((a) => a.status === "paid" || a.status === "requested");
      const settings = await advancesService.settings();
      const drivers = await lookup("drivers", idsOf(list, "driverId"), { name: 1, phone: 1 });
      const by = new Map<string, Row & { paid: string; pending: string; outstanding: string; paidCount: number; pendingCount: number }>();
      for (const a of list) {
        const d = a.driverId ? drivers.get(String(a.driverId)) : undefined;
        const k = a.driverId ? `d:${a.driverId}` : `p:${(a.payeeName ?? "").toLowerCase()}`;
        const r = by.get(k) ?? { payee: (d?.name as string | undefined) ?? a.payeeName ?? "—", phone: (d?.phone as string | undefined) ?? null, paidCount: 0, paid: "0.00", pendingCount: 0, pending: "0.00", outstanding: "0.00" };
        if (a.status === "paid") {
          r.paidCount += 1;
          r.paid = addAmounts(r.paid, String(a.amount));
          const b = advancesService.balanceOf(a, settings);
          if (b?.tracked) r.outstanding = addAmounts(r.outstanding, b.outstanding);
        } else {
          r.pendingCount += 1;
          r.pending = addAmounts(r.pending, String(a.amount));
        }
        by.set(k, r);
      }
      const rows: Row[] = [...by.values()].sort((a, b) => Number(b.paid) + Number(b.pending) - (Number(a.paid) + Number(a.pending)));
      return {
        columns: [
          column("payee", "Driver / payee"),
          column("phone", "Phone"),
          column("paidCount", "Paid", "number"),
          column("paid", "Paid amount", "money"),
          column("pendingCount", "Pending", "number"),
          column("pending", "Pending amount", "money"),
          column("outstanding", "To settle", "money"),
        ],
        rows,
        totals: rows.length ? { paidCount: rows.reduce((s, r) => s + Number(r.paidCount), 0), paid: sum(rows, "paid"), pendingCount: rows.reduce((s, r) => s + Number(r.pendingCount), 0), pending: sum(rows, "pending"), outstanding: sum(rows, "outstanding") } : null,
      };
    }
    case "monthly_finance": {
      const months: { from: string; to: string; label: string }[] = [];
      for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
        const [y, mo] = m.split("-").map(Number) as [number, number];
        const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
        months.push({ from: m === from.slice(0, 7) ? from : `${m}-01`, to: last < to ? last : to, label: m });
        m = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
      }
      const rows: Row[] = [];
      for (const p of months) {
        const [l, c, pending] = await Promise.all([
          ledgerTotals(p.from, p.to, q.vendorId),
          collectionsIn(p.from, p.to),
          col("driver_advances").aggregate<{ total: unknown }>([
            { $match: { status: "requested", deletedAt: null, requestDate: { $gte: p.from, $lte: p.to }, ...(q.vendorId ? { vendorId: q.vendorId } : {}) } },
            { $group: { _id: null, total: { $sum: { $toDecimal: "$amount" } } } },
          ]),
        ]);
        rows.push({
          month: p.label,
          income: l.income,
          fuel: l.fuel,
          toll: l.toll,
          advances: l.advances,
          other: l.other,
          expenses: l.expenses,
          net: l.net,
          collections: c.amount,
          pending: pending[0] ? Number(String(pending[0].total)).toFixed(2) : "0.00",
        });
      }
      const keys = ["income", "fuel", "toll", "advances", "other", "expenses", "net", "collections", "pending"];
      return {
        columns: [
          column("month", "Month"),
          column("income", "Income", "money"),
          column("fuel", "Fuel", "money"),
          column("toll", "Toll", "money"),
          column("advances", "Driver advances paid", "money"),
          column("other", "Other expenses", "money"),
          column("expenses", "Total expenses", "money"),
          column("net", "Net", "money"),
          column("collections", "Receipts collected", "money"),
          column("pending", "Advances pending", "money"),
        ],
        rows,
        totals: rows.length ? Object.fromEntries(keys.map((k) => [k, k === "net" ? subtractAmounts(sum(rows, "income") ?? "0.00", sum(rows, "expenses") ?? "0.00") : sum(rows, k)])) : null,
      };
    }
  }
}
