import "server-only";
import { compareDecimals, decOut, DEFAULT_TIME_ZONE, fixed, lastDayOfMonth, subtractDecimals, sumDecimals, todayIST, zonedMidnight } from "@vms/domain";
import { type AttentionItem, REQUIRED_DOCUMENTS, type VehicleOverview, type VehicleTimelineItem } from "@vms/contracts";
import type { AuthContext } from "../../core/context";
import { col } from "../../core/mongo";
import { found } from "../../core/query";
import { maintenanceService } from "../maintenance/maintenance.service";
import { boardService } from "./board.service";

/**
 * Vehicle 360 control centre: everything someone needs to understand one truck without visiting
 * five modules — where it is in the day, this month's income and costs, what needs attention
 * (documents, service, alerts, advances) and a merged timeline of what happened to it.
 */

const DOC_LABEL: Record<string, string> = { rc: "RC", insurance: "Insurance", puc: "PUC", fitness: "Fitness", permit: "Permit" };
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function vehicleOverview(actor: AuthContext, vehicleId: string): Promise<VehicleOverview> {
  const can = (p: string) => actor.permissions.has(p as never);
  const vehicle = found(await col("vehicles").findOne({ _id: vehicleId, deletedAt: null }, { projection: { registrationNumber: 1, currentLocation: 1, currentLocationAt: 1 } }), "Vehicle");
  const today = todayIST();
  const month = `${today.slice(0, 7)}`;
  const monthStart = zonedMidnight(`${month}-01`, DEFAULT_TIME_ZONE);
  const none = Promise.resolve([] as never[]);

  const [board, finance, categories, tripsMonth, advances, docs, plans, openAlerts, recentTrips, assignments, fuel, workOrders] = await Promise.all([
    can("trip.read") ? boardService.board({ vehicleIds: [vehicleId] }) : Promise.resolve(null),
    can("finance.read")
      ? col("finance_entries").aggregate<{ _id: { kind: string; categoryId: string }; total: unknown }>([
          { $match: { vehicleId, status: "posted", entryDate: { $gte: `${month}-01`, $lte: lastDayOfMonth(month) } } },
          { $group: { _id: { kind: "$kind", categoryId: "$categoryId" }, total: { $sum: { $toDecimal: "$total" } } } },
        ])
      : none,
    can("finance.read") ? col("finance_categories").find({}, { projection: { name: 1 } }).toArray() : none,
    col("trips")
      .find({ vehicleId, deletedAt: null, status: "completed", completedAt: { $gte: monthStart } }, { projection: { actualDistanceKm: 1, estimatedDistanceKm: 1 } })
      .toArray(),
    can("advance.read")
      ? col("driver_advances").find({ vehicleId, deletedAt: null, $or: [{ status: "requested" }, { requestDate: { $gte: addDays(today, -45) } }] }, { sort: { _id: -1 }, limit: 30 }).toArray()
      : none,
    can("document.read") ? col("documents").find({ ownerType: "vehicle", ownerId: vehicleId, deletedAt: null, isCurrent: { $in: [1, true] } }, { projection: { docType: 1, expiresOn: 1 } }).toArray() : none,
    can("maintenance.read") ? maintenanceService.plans({ vehicleId, due: "all" }) : none,
    can("alert.read") ? col("alerts").countDocuments({ vehicleId, status: { $in: ["open", "acknowledged"] } }) : Promise.resolve(0),
    col("trips")
      .find({ vehicleId, deletedAt: null }, { sort: { plannedDepartureAt: -1 }, limit: 8, projection: { code: 1, status: 1, startedAt: 1, arrivedAt: 1, completedAt: 1, plannedDepartureAt: 1, cancelledAt: 1, lrNumber: 1 } })
      .toArray(),
    col("vehicle_driver_assignments").find({ vehicleId }, { sort: { startsAt: -1 }, limit: 5 }).toArray(),
    can("fuel.read") ? col("fuel_transactions").find({ vehicleId }, { sort: { filledAt: -1 }, limit: 5, projection: { filledAt: 1, litres: 1, totalCost: 1, stationName: 1 } }).toArray() : none,
    can("maintenance.read") ? col("work_orders").find({ vehicleId }, { sort: { _id: -1 }, limit: 5, projection: { number: 1, title: 1, status: 1, startedAt: 1, completedAt: 1, createdAt: 1 } }).toArray() : none,
  ]);

  // ── this month ──
  let monthBlock: VehicleOverview["month"] = null;
  if (can("finance.read")) {
    const catName = new Map(categories.map((c) => [c._id, c.name as string]));
    const incomeParts: string[] = [];
    const byCat: { name: string; amount: string }[] = [];
    for (const f of finance) {
      if (f._id.kind === "income") incomeParts.push(decOut(f.total));
      else byCat.push({ name: catName.get(f._id.categoryId) ?? "Other", amount: decOut(f.total) });
    }
    const income = fixed(sumDecimals(incomeParts), 2);
    const expenses = fixed(sumDecimals(byCat.map((c) => c.amount)), 2);
    const distance = tripsMonth.reduce((t, x) => t + Number(x.actualDistanceKm ?? x.estimatedDistanceKm ?? 0), 0);
    const paid = fixed(sumDecimals(advances.filter((a) => a.status === "paid" && String(a.paidOn ?? "") >= `${month}-01`).map((a) => a.amount as string)), 2);
    monthBlock = {
      month,
      tripsCompleted: tripsMonth.length,
      income,
      expenses,
      profit: subtractDecimals(income, expenses),
      advancesPaid: paid,
      topExpenses: byCat
        .sort((a, b) => compareDecimals(b.amount, a.amount))
        .slice(0, 4)
        .map((c) => ({ name: c.name, amount: c.amount })),
      distanceKm: distance > 0 ? Math.round(distance) : null,
      costPerKm: distance > 0 ? (Number(expenses) / distance).toFixed(2) : null,
    };
  }

  // ── needs attention ──
  const attention: AttentionItem[] = [];
  const add = (a: AttentionItem) => a.count > 0 && attention.push(a);
  if (can("document.read")) {
    const soon = addDays(today, 30);
    const expired = docs.filter((d) => d.expiresOn && String(d.expiresOn) < today);
    const expiring = docs.filter((d) => d.expiresOn && String(d.expiresOn) >= today && String(d.expiresOn) <= soon);
    const have = new Set(docs.map((d) => d.docType as string));
    const missing = (REQUIRED_DOCUMENTS.vehicle ?? []).filter((t) => !have.has(t));
    const label = (t: string) => DOC_LABEL[t] ?? t;
    add({ key: "docs_expired", severity: "critical", count: expired.length, title: `${expired.map((d) => label(d.docType as string)).join(", ")} expired`, detail: "The truck should not run until it is renewed.", href: `/vehicles/view?id=${vehicleId}&tab=documents` });
    add({ key: "docs_expiring", severity: "warning", count: expiring.length, title: `${expiring.map((d) => label(d.docType as string)).join(", ")} expiring within 30 days`, detail: expiring.map((d) => `${label(d.docType as string)} on ${d.expiresOn as string}`).join(" · "), href: `/vehicles/view?id=${vehicleId}&tab=documents` });
    add({ key: "docs_missing", severity: "info", count: missing.length, title: `${missing.map(label).join(", ")} not on file`, detail: "Add them to get expiry reminders.", href: `/vehicles/view?id=${vehicleId}&tab=documents` });
  }
  const overdue = plans.filter((p) => p.dueStatus === "overdue");
  const dueSoon = plans.filter((p) => p.dueStatus === "due_soon");
  add({ key: "service_overdue", severity: "critical", count: overdue.length, title: `Service overdue: ${overdue.map((p) => p.name).join(", ")}`, detail: "", href: `/vehicles/view?id=${vehicleId}&tab=maintenance` });
  add({ key: "service_due", severity: "warning", count: dueSoon.length, title: `Service due soon: ${dueSoon.map((p) => p.name).join(", ")}`, detail: "", href: `/vehicles/view?id=${vehicleId}&tab=maintenance` });
  add({ key: "alerts", severity: "warning", count: openAlerts, title: `${openAlerts} open alert${openAlerts === 1 ? "" : "s"}`, detail: "", href: `/vehicles/view?id=${vehicleId}&tab=alerts` });
  const waiting = advances.filter((a) => a.status === "requested");
  add({ key: "advances", severity: "warning", count: waiting.length, title: `${waiting.length} advance${waiting.length === 1 ? "" : "s"} waiting for payment`, detail: waiting.map((a) => `${a.code as string} · ₹${Number(a.amount).toLocaleString("en-IN")}`).join(" · "), href: "/advances" });
  const row = board?.rows[0];
  if (row?.status === "no_driver") add({ key: "no_driver", severity: "warning", count: 1, title: "No driver assigned", detail: "Assign one before the next load.", href: `/vehicles/view?id=${vehicleId}&tab=driver` });
  const order = { critical: 0, warning: 1, info: 2 };
  attention.sort((a, b) => order[a.severity] - order[b.severity]);

  // ── timeline ──
  const timeline: VehicleTimelineItem[] = [];
  const push = (at: Date | string | null | undefined, item: Omit<VehicleTimelineItem, "at">) => at && timeline.push({ at: typeof at === "string" ? at : at.toISOString(), ...item });
  for (const t of recentTrips) {
    const href = `/trips/view?id=${t._id}`;
    const ref = [t.code as string, t.lrNumber && `LR ${t.lrNumber as string}`].filter(Boolean).join(" · ");
    push(t.completedAt as Date, { kind: "trip", title: "Trip completed (unloaded)", detail: ref, href });
    push(t.arrivedAt as Date, { kind: "trip", title: "Reached destination", detail: ref, href });
    push(t.startedAt as Date, { kind: "trip", title: "Trip started", detail: ref, href });
    if (!t.startedAt && t.plannedDepartureAt) push(t.plannedDepartureAt as Date, { kind: "trip", title: t.status === "scheduled" ? "Load planned" : "Load assigned", detail: ref, href });
    push(t.cancelledAt as Date, { kind: "trip", title: "Load cancelled", detail: ref, href });
  }
  for (const a of advances.slice(0, 8)) {
    push(a.requestedAt as Date, { kind: "advance", title: `Advance requested · ₹${Number(a.amount).toLocaleString("en-IN")}`, detail: `${a.code as string} · ${a.type as string}`, href: "/advances" });
    if (a.status === "paid") push(a.decidedAt as Date, { kind: "advance", title: `Advance paid · ₹${Number(a.amount).toLocaleString("en-IN")}`, detail: a.paymentReference as string, href: "/advances" });
  }
  const driverIds = [...new Set(assignments.map((a) => a.driverId as string))];
  const drivers = driverIds.length ? await col("drivers").find({ _id: { $in: driverIds } }, { projection: { name: 1 } }).toArray() : [];
  const driverName = new Map(drivers.map((d) => [d._id, d.name as string]));
  for (const a of assignments) {
    push(a.startsAt as Date, { kind: "driver", title: `Driver: ${driverName.get(a.driverId as string) ?? "—"}`, detail: (a.reason as string | null) ?? null, href: `/drivers?id=${a.driverId as string}` });
    push(a.endsAt as Date, { kind: "driver", title: `${driverName.get(a.driverId as string) ?? "Driver"} left the vehicle`, detail: null, href: null });
  }
  for (const f of fuel) push(f.filledAt as Date, { kind: "fuel", title: `Fuel ${Number(f.litres)} L · ₹${Number(f.totalCost).toLocaleString("en-IN")}`, detail: (f.stationName as string | null) ?? null, href: `/vehicles/view?id=${vehicleId}&tab=fuel` });
  for (const w of workOrders) push((w.completedAt ?? w.startedAt ?? w.createdAt) as Date, { kind: "maintenance", title: `${w.title as string} (${String(w.status).replace(/_/g, " ")})`, detail: w.number as string, href: `/vehicles/view?id=${vehicleId}&tab=maintenance` });
  if (vehicle.currentLocationAt) push(vehicle.currentLocationAt as Date, { kind: "place", title: `Reported at ${vehicle.currentLocation as string}`, detail: null, href: null });
  timeline.sort((a, b) => (a.at < b.at ? 1 : -1));

  return { vehicleId, board: row ?? null, month: monthBlock, attention, timeline: timeline.slice(0, 15) };
}
