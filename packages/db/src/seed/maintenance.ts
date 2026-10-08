import { nextDue, todayIn, uuidv7 } from "@vms/domain";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../client";
import { alertRules, financeCategories, financeEntries, maintenancePlans, suppliers, tenantCounters, tenants, vehicleComponents, vehicles, vehicleStates, workOrderLines, workOrders } from "../schema";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min, pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

const PLANS = [
  { name: "Engine oil and filter", intervalDays: 90, intervalKm: 10000 },
  { name: "Full service", intervalDays: 180, intervalKm: 20000 },
  { name: "Brake inspection", intervalDays: 60, intervalKm: 15000 },
] as const;

const CORRECTIVE = [
  { title: "Clutch plate replacement", parts: [["Clutch plate", 1, 9800], ["Pressure plate", 1, 6400]], labour: 3500 },
  { title: "Radiator leak repair", parts: [["Radiator hose", 2, 850], ["Coolant (5 L)", 2, 1200]], labour: 1800 },
  { title: "Alternator repair", parts: [["Alternator brushes", 1, 1400]], labour: 2200 },
  { title: "Brake pad replacement", parts: [["Brake pads (set)", 2, 3200]], labour: 1500 },
  { title: "Air pressure leak", parts: [["Air pipe", 1, 950]], labour: 1200 },
] as const;

const dayAdd = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface MaintenanceSeedResult {
  created: boolean;
  plans: number;
  workOrders: number;
  components: number;
}

/** Service plans for every vehicle, a work-order history and tyres / batteries. Idempotent. */
export async function seedMaintenance(db: Database, tenantId: string, now = new Date()): Promise<MaintenanceSeedResult> {
  const existing = await db.select({ id: maintenancePlans.id }).from(maintenancePlans).where(eq(maintenancePlans.tenantId, tenantId)).limit(1);
  if (existing.length) return { created: false, plans: 0, workOrders: 0, components: 0 };
  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 43) + c.charCodeAt(0)) >>> 0, 8080));

  return db.transaction(async (tx) => {
    const [tenant] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    const today = todayIn(tenant?.tz ?? "Asia/Kolkata", now);
    const fleet = await tx
      .select({ id: vehicles.id, vendorId: vehicles.vendorId, type: vehicles.vehicleType, odo: vehicles.odometerKm, tracked: vehicleStates.odometerKm })
      .from(vehicles)
      .leftJoin(vehicleStates, eq(vehicleStates.vehicleId, vehicles.id))
      .where(and(eq(vehicles.tenantId, tenantId), isNull(vehicles.deletedAt)));
    const workshops = (await tx.select({ id: suppliers.id, types: suppliers.types }).from(suppliers).where(eq(suppliers.tenantId, tenantId))).filter((s) => (s.types as string[]).some((t) => t === "workshop" || t === "service_center"));
    const cats = Object.fromEntries((await tx.select({ id: financeCategories.id, code: financeCategories.code }).from(financeCategories).where(eq(financeCategories.tenantId, tenantId))).map((c) => [c.code, c.id]));

    const plans: (typeof maintenancePlans.$inferInsert)[] = [];
    const orders: (typeof workOrders.$inferInsert)[] = [];
    const lines: (typeof workOrderLines.$inferInsert)[] = [];
    const entries: (typeof financeEntries.$inferInsert)[] = [];
    const parts: (typeof vehicleComponents.$inferInsert)[] = [];
    let n = 0;
    const order = (o: Omit<typeof workOrders.$inferInsert, "id" | "tenantId" | "number" | "partsCost" | "labourCost" | "total">, items: { kind: "part" | "labour"; description: string; quantity: number; unitCost: number }[]) => {
      const id = uuidv7();
      n += 1;
      let p = 0;
      let l = 0;
      for (const it of items) {
        const amount = it.quantity * it.unitCost;
        if (it.kind === "part") p += amount;
        else l += amount;
        lines.push({ id: uuidv7(), tenantId, workOrderId: id, kind: it.kind, description: it.description, quantity: it.quantity.toFixed(2), unitCost: it.unitCost.toFixed(2), amount: amount.toFixed(2) });
      }
      const tax = Math.round((p + l) * 0.18);
      const row = { ...o, id, tenantId, number: `WO-${String(n).padStart(5, "0")}`, partsCost: p.toFixed(2), labourCost: l.toFixed(2), taxAmount: tax.toFixed(2), total: (p + l + tax).toFixed(2) };
      orders.push(row);
      if (o.status === "completed" && cats.maintenance && cats.repair) {
        entries.push({
          id: uuidv7(),
          tenantId,
          vendorId: o.vendorId,
          vehicleId: o.vehicleId,
          supplierId: o.supplierId ?? null,
          categoryId: o.kind === "preventive" ? cats.maintenance : cats.repair,
          kind: "expense",
          entryDate: o.completedAt!.toISOString().slice(0, 10),
          amount: (p + l).toFixed(2),
          taxAmount: tax.toFixed(2),
          total: (p + l + tax).toFixed(2),
          status: "posted",
          source: "maintenance",
          sourceId: id,
          reference: row.number,
          description: o.title,
          approvedAt: now,
          postedAt: now,
        });
      }
      return id;
    };

    for (const v of fleet) {
      const odo = Math.max(Number(v.odo ?? 0), Number(v.tracked ?? 0)) || r.int(40_000, 260_000);
      const supplierId = workshops.length ? r.pick(workshops).id : null;
      for (const tpl of PLANS) {
        // Spread the last service so that a few plans are due or overdue today.
        const ago = r.int(5, tpl.intervalDays + 12);
        const lastOn = dayAdd(today, -ago);
        const lastKm = Math.max(0, odo - Math.round((ago / tpl.intervalDays) * tpl.intervalKm * (0.6 + r.next() * 0.6)));
        const due = nextDue(tpl, lastOn, lastKm);
        const planId = uuidv7();
        plans.push({ id: planId, tenantId, vendorId: v.vendorId, vehicleId: v.id, name: tpl.name, intervalDays: tpl.intervalDays, intervalKm: tpl.intervalKm, lastDoneOn: lastOn, lastDoneKm: lastKm.toFixed(1), nextDueOn: due.nextDueOn, nextDueKm: due.nextDueKm?.toFixed(1) ?? null });
        // The service that set "last done".
        if (ago <= 60) {
          const done = new Date(`${lastOn}T10:00:00Z`);
          order(
            { vendorId: v.vendorId, vehicleId: v.id, planId, kind: "preventive", status: "completed", title: tpl.name, supplierId, scheduledOn: lastOn, odometerKm: lastKm.toFixed(1), startedAt: done, completedAt: new Date(done.getTime() + 4 * 3600_000) },
            tpl.name.startsWith("Engine oil")
              ? [
                  { kind: "part", description: "Engine oil 15W-40 (L)", quantity: v.type === "lcv" ? 7 : 18, unitCost: 340 },
                  { kind: "part", description: "Oil filter", quantity: 1, unitCost: 650 },
                  { kind: "labour", description: "Oil change", quantity: 1, unitCost: 800 },
                ]
              : tpl.name === "Full service"
                ? [
                    { kind: "part", description: "Service kit (filters, belts)", quantity: 1, unitCost: 5400 },
                    { kind: "labour", description: "Full service labour", quantity: 1, unitCost: 3500 },
                  ]
                : [{ kind: "labour", description: "Brake inspection and adjustment", quantity: 1, unitCost: 900 }],
          );
        } else if (r.chance(0.15)) {
          // Some overdue plans already have a work order raised.
          order({ vendorId: v.vendorId, vehicleId: v.id, planId, kind: "preventive", status: r.chance(0.5) ? "in_progress" : "open", priority: "high", title: tpl.name, supplierId, scheduledOn: dayAdd(today, r.int(0, 3)), startedAt: null }, []);
        }
      }
      // Occasional breakdowns.
      if (r.chance(0.25)) {
        const c = r.pick(CORRECTIVE);
        const ago = r.int(2, 80);
        const done = new Date(Date.parse(`${dayAdd(today, -ago)}T09:00:00Z`));
        const open = ago < 4 && r.chance(0.6);
        order(
          { vendorId: v.vendorId, vehicleId: v.id, kind: "corrective", status: open ? "in_progress" : "completed", priority: r.pick(["normal", "high", "urgent"] as const), title: c.title, supplierId, scheduledOn: dayAdd(today, -ago), odometerKm: (odo - ago * 180).toFixed(1), startedAt: done, completedAt: open ? null : new Date(done.getTime() + r.int(3, 30) * 3600_000), resolution: open ? null : "Repaired and road-tested" },
          [...c.parts.map(([description, quantity, unitCost]) => ({ kind: "part" as const, description, quantity, unitCost })), { kind: "labour" as const, description: "Labour", quantity: 1, unitCost: c.labour }],
        );
      }
      // Tyres and a battery.
      const positions = v.type === "lcv" || v.type === "car" ? ["FL", "FR", "RL1", "RR1"] : ["FL", "FR", "RL1", "RL2", "RR1", "RR2"];
      for (const pos of positions) {
        const ageDays = r.int(30, 520);
        const tread = Math.max(2.5, 16 - ageDays / 55 - r.next() * 2);
        parts.push({ id: uuidv7(), tenantId, vendorId: v.vendorId, vehicleId: v.id, kind: "tyre", position: pos, serialNumber: `${r.pick(["MRF", "APL", "CEAT", "JK"])}${r.int(100000, 999999)}`, brand: r.pick(["MRF", "Apollo", "CEAT", "JK Tyre"]), model: v.type === "lcv" ? "Steel Muscle" : "Super Lug", installedOn: dayAdd(today, -ageDays), installedKm: Math.max(0, odo - ageDays * 160).toFixed(1), cost: (v.type === "lcv" ? 9500 : 21500).toFixed(2), condition: tread < 4 ? "replace" : tread < 7 ? "worn" : tread < 11 ? "fair" : "good", treadMm: tread.toFixed(1) });
      }
      const batteryAge = r.int(60, 1100);
      parts.push({ id: uuidv7(), tenantId, vendorId: v.vendorId, vehicleId: v.id, kind: "battery", position: null, serialNumber: `EXD${r.int(1000000, 9999999)}`, brand: r.pick(["Exide", "Amaron"]), model: v.type === "lcv" ? "80Ah" : "150Ah", installedOn: dayAdd(today, -batteryAge), cost: (v.type === "lcv" ? 7200 : 14500).toFixed(2), condition: batteryAge > 980 ? "worn" : batteryAge > 600 ? "fair" : "good" });
    }

    const chunk = async <T>(rows: T[], insert: (b: T[]) => Promise<unknown>) => {
      for (let i = 0; i < rows.length; i += 400) await insert(rows.slice(i, i + 400));
    };
    await chunk(plans, (b) => tx.insert(maintenancePlans).values(b));
    await chunk(orders, (b) => tx.insert(workOrders).values(b));
    await chunk(lines, (b) => tx.insert(workOrderLines).values(b));
    await chunk(entries, (b) => tx.insert(financeEntries).values(b).onConflictDoNothing());
    await chunk(parts, (b) => tx.insert(vehicleComponents).values(b));
    await tx.insert(tenantCounters).values({ tenantId, key: "work_order", value: n }).onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.key], set: { value: n } });
    // Maintenance alerts are on now that plans exist.
    await tx.update(alertRules).set({ enabled: true }).where(and(eq(alertRules.tenantId, tenantId), eq(alertRules.type, "maintenance_due"), isNull(alertRules.parentId)));
    return { created: true, plans: plans.length, workOrders: orders.length, components: parts.length };
  });
}
