import "server-only";
import { type FinanceOverview, financeOverviewQuery } from "@vms/contracts";
import { addAmounts, subtractAmounts } from "@vms/domain";
import type { AuthContext } from "@/server/core/context";
import { Errors } from "@/server/core/errors";
import { col } from "@/server/core/mongo";
import { route } from "@/server/core/router";
import { tenantSettings } from "@/server/core/tenant-settings";
import { advancesService } from "../advances/advances.service";
import { decOut } from "./decimal";

/**
 * Ledger totals for a period from posted finance entries — the one place fuel, toll, paid advances,
 * maintenance and freight all post to — so a figure is never counted twice. Paid advances are the
 * entries with source "advance"; "other" is every expense that is not fuel, toll or an advance.
 */
export async function ledgerTotals(from: string, to: string, vendorId?: string) {
  const [cats, groups] = await Promise.all([
    col("finance_categories").find({}, { projection: { code: 1, name: 1, kind: 1 } }).toArray(),
    col("finance_entries").aggregate<{ _id: { categoryId: string; kind: "income" | "expense"; advance: boolean }; total: unknown }>([
      { $match: { status: "posted", entryDate: { $gte: from, $lte: to }, ...(vendorId ? { vendorId } : {}) } },
      { $group: { _id: { categoryId: "$categoryId", kind: "$kind", advance: { $eq: ["$source", "advance"] } }, total: { $sum: { $toDecimal: "$total" } } } },
    ]),
  ]);
  const cat = new Map(cats.map((c) => [String(c._id), { code: String(c.code), name: String(c.name) }]));
  const t = { income: "0.00", fuel: "0.00", toll: "0.00", advances: "0.00", other: "0.00", expenses: "0.00" };
  const byCat = new Map<string, { code: string; name: string; kind: "income" | "expense"; amount: string }>();
  for (const g of groups) {
    const amount = decOut(g.total) ?? "0.00";
    const c = cat.get(String(g._id.categoryId)) ?? { code: "other", name: "Other" };
    if (g._id.kind === "income") t.income = addAmounts(t.income, amount);
    else {
      t.expenses = addAmounts(t.expenses, amount);
      const bucket = g._id.advance ? "advances" : c.code === "fuel" ? "fuel" : c.code === "toll" ? "toll" : "other";
      t[bucket] = addAmounts(t[bucket], amount);
    }
    const key = g._id.advance ? "advance" : c.code;
    const cur = byCat.get(key) ?? { code: key, name: g._id.advance ? "Driver advances" : c.name, kind: g._id.kind, amount: "0.00" };
    cur.amount = addAmounts(cur.amount, amount);
    byCat.set(key, cur);
  }
  return {
    ...t,
    net: subtractAmounts(t.income, t.expenses),
    byCategory: [...byCat.values()].filter((c) => Number(c.amount) !== 0).sort((a, b) => Number(b.amount) - Number(a.amount)),
  };
}

/** Customer receipts recorded in the period (billing collections). */
export async function collectionsIn(from: string, to: string) {
  const [r] = await col("payments").aggregate<{ n: number; total: unknown }>([
    { $match: { direction: "received", paymentDate: { $gte: from, $lte: to } } },
    { $group: { _id: null, n: { $sum: 1 }, total: { $sum: { $toDecimal: "$amount" } } } },
  ]);
  return { count: r?.n ?? 0, amount: decOut(r?.total) ?? "0.00" };
}

/**
 * Posted income and expenses, and advances paid, per day (per month for periods over 62 days), with
 * every day or month of the period present (zeros where nothing happened). Same filters as the totals.
 */
export async function seriesIn(from: string, to: string, withAdvances: boolean): Promise<FinanceOverview["series"]> {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  const unit = days > 62 ? "month" : "day";
  const len = unit === "day" ? 10 : 7;
  const [entries, paid] = await Promise.all([
    col("finance_entries").aggregate<{ _id: { at: string; kind: "income" | "expense" }; total: unknown }>([
      { $match: { status: "posted", entryDate: { $gte: from, $lte: to } } },
      { $group: { _id: { at: { $substrBytes: ["$entryDate", 0, len] }, kind: "$kind" }, total: { $sum: { $toDecimal: "$total" } } } },
    ]),
    withAdvances
      ? col("driver_advances").aggregate<{ _id: string; n: number; total: unknown }>([
          { $match: { status: "paid", paidOn: { $gte: from, $lte: to }, deletedAt: null } },
          { $group: { _id: { $substrBytes: ["$paidOn", 0, len] }, n: { $sum: 1 }, total: { $sum: { $toDecimal: "$amount" } } } },
        ])
      : Promise.resolve([]),
  ]);
  const keys: string[] = [];
  if (unit === "day") for (let i = 0; i < days; i++) keys.push(new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  else for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
    keys.push(m);
    const [y, mo] = m.split("-").map(Number) as [number, number];
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  const points = new Map(keys.map((at) => [at, { at, income: "0.00", expenses: "0.00", advancesPaid: "0.00", advancesPaidCount: 0 }]));
  for (const e of entries) {
    const pt = points.get(e._id.at);
    if (!pt) continue;
    const amount = decOut(e.total) ?? "0.00";
    if (e._id.kind === "income") pt.income = addAmounts(pt.income, amount);
    else pt.expenses = addAmounts(pt.expenses, amount);
  }
  for (const a of paid) {
    const pt = points.get(a._id);
    if (!pt) continue;
    pt.advancesPaid = addAmounts(pt.advancesPaid, decOut(a.total) ?? "0.00");
    pt.advancesPaidCount += a.n;
  }
  return { unit, points: [...points.values()] };
}

async function overview(actor: AuthContext, q: { from?: string; to?: string }): Promise<FinanceOverview> {
  const settings = await tenantSettings();
  const to = q.to ?? settings.today;
  const from = q.from ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw Errors.validation([{ path: "to", message: "The end must be after the start" }]);

  const canAdvances = actor.permissions.has("advance.read");
  const [ledger, collections, advances, entries, receipts, series] = await Promise.all([
    ledgerTotals(from, to),
    collectionsIn(from, to),
    canAdvances
      ? Promise.all([
          col("driver_advances").aggregate<{ n: number; total: unknown }>([
            { $match: { status: "requested", deletedAt: null } },
            { $group: { _id: null, n: { $sum: 1 }, total: { $sum: { $toDecimal: "$amount" } } } },
          ]),
          col("driver_advances").aggregate<{ n: number; total: unknown }>([
            { $match: { status: "paid", paidOn: { $gte: from, $lte: to }, deletedAt: null } },
            { $group: { _id: null, n: { $sum: 1 }, total: { $sum: { $toDecimal: "$amount" } } } },
          ]),
          advancesService.summary(),
        ])
      : null,
    col("finance_entries").find({ status: { $in: ["posted", "approved", "submitted", "draft"] }, entryDate: { $gte: from, $lte: to } }, { sort: { entryDate: -1, _id: -1 }, limit: 25 }).toArray(),
    col("payments").find({ direction: "received", paymentDate: { $gte: from, $lte: to } }, { sort: { paymentDate: -1, _id: -1 }, limit: 10 }).toArray(),
    seriesIn(from, to, canAdvances),
  ]);

  const ids = (rows: { [k: string]: unknown }[], k: string) => [...new Set(rows.map((r) => r[k]).filter((x): x is string => typeof x === "string"))];
  const [cats, vehicles, drivers, vendors, customers, suppliers] = await Promise.all([
    col("finance_categories").find({ _id: { $in: ids(entries, "categoryId") } }, { projection: { name: 1 } }).toArray(),
    col("vehicles").find({ _id: { $in: ids(entries, "vehicleId") } }, { projection: { registrationNumber: 1 } }).toArray(),
    col("drivers").find({ _id: { $in: ids(entries, "driverId") } }, { projection: { name: 1 } }).toArray(),
    col("vendors").find({ _id: { $in: ids(entries, "vendorId") } }, { projection: { name: 1 } }).toArray(),
    col("customers").find({ _id: { $in: [...ids(entries, "customerId"), ...ids(receipts, "customerId")] } }, { projection: { name: 1 } }).toArray(),
    col("suppliers").find({ _id: { $in: ids(entries, "supplierId") } }, { projection: { name: 1 } }).toArray(),
  ]);
  const name = (list: { _id: unknown; [k: string]: unknown }[], field = "name") => new Map(list.map((x) => [String(x._id), String(x[field])]));
  const catName = name(cats);
  const reg = name(vehicles, "registrationNumber");
  const driverName = name(drivers);
  const vendorName = name(vendors);
  const customerName = name(customers);
  const supplierName = name(suppliers);

  const recent: FinanceOverview["recent"] = [
    ...entries.map((e) => ({
      id: String(e._id),
      kind: "entry" as const,
      date: String(e.entryDate),
      reference: (e.reference as string | null) ?? null,
      vehicle: reg.get(String(e.vehicleId)) ?? null,
      party:
        driverName.get(String(e.driverId)) ??
        (e.kind === "income" ? customerName.get(String(e.customerId)) : supplierName.get(String(e.supplierId))) ??
        vendorName.get(String(e.vendorId)) ??
        null,
      category: e.source === "advance" ? "Driver advance" : (catName.get(String(e.categoryId)) ?? "—"),
      amount: String(e.total ?? e.amount),
      direction: (e.kind === "income" ? "in" : "out") as "in" | "out",
      status: String(e.status),
      href: `/finance?entry=${String(e._id)}`,
    })),
    ...receipts.map((p) => ({
      id: String(p._id),
      kind: "receipt" as const,
      date: String(p.paymentDate),
      reference: (p.reference as string | null) ?? null,
      vehicle: null,
      party: customerName.get(String(p.customerId)) ?? null,
      category: "Customer receipt",
      amount: String(p.amount),
      direction: "in" as const,
      status: "received",
      href: "/billing",
    })),
  ]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, 25);

  const ca = (r: { n: number; total: unknown }[] | undefined) => ({ count: r?.[0]?.n ?? 0, amount: decOut(r?.[0]?.total) ?? "0.00" });
  return {
    from,
    to,
    advances: advances ? { pending: ca(advances[0]), paid: ca(advances[1]), outstanding: advances[2].outstanding } : null,
    ledger,
    collections,
    series,
    recent,
  };
}

route({ method: "GET", path: "/finance/overview", access: { permissions: ["finance.read"] }, query: financeOverviewQuery, handler: ({ auth, query }) => overview(auth!, query) });
