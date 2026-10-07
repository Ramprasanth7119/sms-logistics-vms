import { and, count, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "@vms/domain";
import type { Database } from "../client";
import {
  branches,
  customerSites,
  customers,
  deviceAssignments,
  devices,
  documents,
  drivers,
  suppliers,
  users,
  vehicleDriverAssignments,
  vehicles,
  vendors,
} from "../schema";

/** Small deterministic PRNG (mulberry32) so the demo fleet is identical on every seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

interface VendorProfile {
  code: string;
  state: string;
  rtos: number[];
  vehicles: number;
  models: { type: string; make: string; model: string; capacity: string; tank: string }[];
  firstNames: string[];
  lastNames: string[];
}

const PROFILES: VendorProfile[] = [
  {
    code: "MRF",
    state: "TN",
    rtos: [1, 2, 4, 9, 10, 18, 22],
    vehicles: 40,
    models: [
      { type: "container", make: "Tata", model: "Prima 4028.S", capacity: "28.00", tank: "365.0" },
      { type: "hcv", make: "Ashok Leyland", model: "4220", capacity: "25.00", tank: "300.0" },
      { type: "trailer", make: "BharatBenz", model: "4028T", capacity: "32.00", tank: "380.0" },
      { type: "hcv", make: "Tata", model: "Signa 4825.TK", capacity: "30.00", tank: "300.0" },
    ],
    firstNames: ["Murugan", "Senthil", "Karthik", "Saravanan", "Arumugam", "Vignesh", "Prakash", "Dinesh", "Ganesan", "Raja"],
    lastNames: ["Selvam", "Kumar", "Raman", "Pandian", "Subramani", "Velu", "Natarajan", "Shanmugam"],
  },
  {
    code: "MILK",
    state: "MH",
    rtos: [12, 14, 42, 11, 9],
    vehicles: 30,
    models: [
      { type: "reefer", make: "Eicher", model: "Pro 2049 Reefer", capacity: "5.00", tank: "90.0" },
      { type: "tanker", make: "Tata", model: "LPT 1512 Milk Tanker", capacity: "10.00", tank: "160.0" },
      { type: "lcv", make: "Mahindra", model: "Furio 7", capacity: "4.50", tank: "90.0" },
    ],
    firstNames: ["Sanjay", "Ganesh", "Rahul", "Vijay", "Sachin", "Sunil", "Mahesh", "Amol", "Nitin", "Prashant"],
    lastNames: ["Patil", "Jadhav", "Pawar", "Shinde", "Kale", "More", "Deshmukh", "Gaikwad"],
  },
  {
    code: "APOLLO",
    state: "KA",
    rtos: [1, 3, 5, 51, 53],
    vehicles: 25,
    models: [
      { type: "icv", make: "Eicher", model: "Pro 3015", capacity: "10.00", tank: "190.0" },
      { type: "hcv", make: "BharatBenz", model: "2823R", capacity: "16.00", tank: "215.0" },
      { type: "container", make: "Ashok Leyland", model: "Ecomet 1615", capacity: "11.00", tank: "185.0" },
    ],
    firstNames: ["Manjunath", "Ravi", "Shivakumar", "Naveen", "Basavaraj", "Mahesh", "Prasanna", "Girish"],
    lastNames: ["Gowda", "Reddy", "Naik", "Hegde", "Shetty", "Rao", "Kumar"],
  },
  {
    code: "STOBIN",
    state: "KL",
    rtos: [7, 39, 41, 43],
    vehicles: 15,
    models: [
      { type: "lcv", make: "Tata", model: "Ultra T.7", capacity: "4.80", tank: "90.0" },
      { type: "icv", make: "Ashok Leyland", model: "Boss 1115", capacity: "8.00", tank: "185.0" },
    ],
    firstNames: ["Anil", "Biju", "Shaji", "Joseph", "Rajesh", "Sunil", "Thomas", "Vinod"],
    lastNames: ["Thomas", "Varghese", "Nair", "Mathew", "Pillai", "Kurian", "Menon"],
  },
];

const CUSTOMERS = [
  { code: "CAF", name: "Coastal Agro Foods", city: "Chennai", state: "Tamil Nadu", gstin: "33AAACC1234A1Z9", sites: [["Ambattur Plant", 13.1143, 80.1548], ["Ennore Port Gate", 13.2335, 80.3255]] },
  { code: "SLT", name: "Sri Lakshmi Textiles", city: "Coimbatore", state: "Tamil Nadu", gstin: "33AAFCS5678B1Z4", sites: [["Tiruppur Unit", 11.1085, 77.3411]] },
  { code: "DDC", name: "Deccan Dairy Cooperative", city: "Pune", state: "Maharashtra", gstin: "27AAAAD9012C1Z7", sites: [["Chakan Chilling Centre", 18.7606, 73.8636], ["Hadapsar Depot", 18.5089, 73.926]] },
  { code: "WGP", name: "Western Ghats Pharma", city: "Mumbai", state: "Maharashtra", gstin: "27AACCW3456D1Z2", sites: [["Bhiwandi Warehouse", 19.2813, 73.0483]] },
  { code: "GCE", name: "Garden City Electronics", city: "Bengaluru", state: "Karnataka", gstin: "29AABCG7890E1Z5", sites: [["Electronic City", 12.8399, 77.677], ["Hosur Road DC", 12.9081, 77.6476]] },
  { code: "MSE", name: "Malabar Spice Exports", city: "Kochi", state: "Kerala", gstin: "32AAECM2345F1Z8", sites: [["Willingdon Island", 9.9658, 76.2649]] },
] as const;

const SUPPLIERS = [
  { code: "HWF-CHN", name: "Highway Fuels Chennai", types: ["fuel_station"], city: "Chennai", state: "Tamil Nadu" },
  { code: "NHF-PUN", name: "NH48 Fuel Point", types: ["fuel_station"], city: "Pune", state: "Maharashtra" },
  { code: "SLT-TYR", name: "Speedline Tyres", types: ["tyre"], city: "Bengaluru", state: "Karnataka" },
  { code: "AUTOFIX", name: "AutoFix Truck Workshop", types: ["workshop", "parts"], city: "Chennai", state: "Tamil Nadu" },
  { code: "SURAKSHA", name: "Suraksha General Insurance", types: ["insurer"], city: "Mumbai", state: "Maharashtra" },
  { code: "FASTPASS", name: "FastPass Toll Services", types: ["toll"], city: "Mumbai", state: "Maharashtra" },
] as const;

function imei(r: ReturnType<typeof rng>): string {
  const body = `35${Array.from({ length: 12 }, () => r.int(0, 9)).join("")}`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    let d = Number(body[13 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return body + String((10 - (sum % 10)) % 10);
}

export interface FleetSeedResult {
  created: boolean;
  vehicles: number;
  drivers: number;
  devices: number;
  documents: number;
}

/**
 * Seed the demo fleet from the specification (spec 01 §9, spec 18) into an existing demo tenant.
 * Idempotent: does nothing if the tenant already has vehicles. Runs with the owner connection.
 */
export async function seedFleet(db: Database, tenantId: string, now = new Date()): Promise<FleetSeedResult> {
  const [existing] = await db.select({ n: count() }).from(vehicles).where(eq(vehicles.tenantId, tenantId));
  if ((existing?.n ?? 0) > 0) return { created: false, vehicles: 0, drivers: 0, devices: 0, documents: 0 };

  // Seed per tenant: device identifiers are unique platform-wide, so tenants must not share IMEIs.
  const r = rng([...tenantId].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 20261008));
  const tag = tenantId.replace(/-/g, "").slice(-4).toUpperCase();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const days = (n: number) => isoDay(new Date(today.getTime() + n * DAY));
  const vendorRows = await db.select({ id: vendors.id, code: vendors.code }).from(vendors).where(eq(vendors.tenantId, tenantId));
  const vendorId = (code: string) => vendorRows.find((v) => v.code === code)!.id;

  const result = { created: true, vehicles: 0, drivers: 0, devices: 0, documents: 0 };

  return db.transaction(async (tx) => {
    // Customers & sites
    for (const c of CUSTOMERS) {
      const id = uuidv7();
      await tx.insert(customers).values({
        id,
        tenantId,
        code: c.code,
        name: c.name,
        gstin: c.gstin,
        billingAddress: { city: c.city, state: c.state, country: "IN" },
        paymentTermsDays: r.pick([15, 30, 45]),
      });
      for (const [name, lat, lng] of c.sites) {
        await tx.insert(customerSites).values({ id: uuidv7(), tenantId, customerId: id, name, latitude: lat, longitude: lng, address: { city: c.city, state: c.state, country: "IN" } });
      }
    }
    // Suppliers
    for (const s of SUPPLIERS) {
      await tx.insert(suppliers).values({ id: uuidv7(), tenantId, code: s.code, name: s.name, types: [...s.types], address: { city: s.city, state: s.state, country: "IN" } });
    }

    const usedRegs = new Set<string>();
    let phoneSeq = 0;
    let driverSeq = 0;

    for (const p of PROFILES) {
      const vId = vendorId(p.code);
      const driverIds: string[] = [];
      // One driver per vehicle plus a few spares.
      for (let i = 0; i < p.vehicles + 3; i++) {
        const id = uuidv7();
        driverSeq++;
        const licenceYear = r.int(2008, 2021);
        const roll = r.next();
        const licenceExpiry = roll < 0.06 ? days(-r.int(5, 120)) : roll < 0.14 ? days(r.int(1, 29)) : days(r.int(60, 2400));
        const rto = String(r.pick(p.rtos)).padStart(2, "0");
        await tx.insert(drivers).values({
          id,
          tenantId,
          vendorId: vId,
          code: `${p.code.slice(0, 3)}-D${String(i + 1).padStart(3, "0")}`,
          name: `${r.pick(p.firstNames)} ${r.pick(p.lastNames)}`,
          phone: `+9197${String(10_000_000 + phoneSeq++ * 7919).slice(-8)}`,
          licenseNumber: `${p.state}${rto}${licenceYear}${String(r.int(1, 9_999_999)).padStart(7, "0")}`,
          licenseClass: "HTV",
          licenseExpiry: licenceExpiry,
          joiningDate: days(-r.int(60, 2200)),
          emergencyContact: { name: `${r.pick(p.firstNames)} ${r.pick(p.lastNames)}`, phone: `+9196${String(20_000_000 + driverSeq * 6113).slice(-8)}`, relation: r.pick(["Spouse", "Brother", "Father"]) },
          status: i >= p.vehicles && r.chance(0.5) ? "on_leave" : "active",
          performanceScore: String(r.int(62, 98)) + ".00",
        });
        await tx.insert(documents).values({
          id: uuidv7(), tenantId, vendorId: vId, ownerType: "driver", ownerId: id, docType: "licence",
          number: null, issuedOn: `${licenceYear}-0${r.int(1, 9)}-1${r.int(0, 9)}`, expiresOn: licenceExpiry, issuingAuthority: `RTO ${p.state}-${rto}`,
        });
        result.documents++;
        driverIds.push(id);
        result.drivers++;
      }

      for (let i = 0; i < p.vehicles; i++) {
        const id = uuidv7();
        const m = r.pick(p.models);
        let reg: string;
        do {
          reg = `${p.state}${String(r.pick(p.rtos)).padStart(2, "0")}${String.fromCharCode(65 + r.int(0, 25))}${String.fromCharCode(65 + r.int(0, 25))}${String(r.int(1000, 9999))}`;
        } while (usedRegs.has(reg));
        usedRegs.add(reg);
        const year = r.int(2015, 2025);
        const lifecycle = i === p.vehicles - 1 && p.vehicles > 20 ? "inactive" : "active";
        const maintenance = lifecycle === "active" && r.chance(0.04);
        // About one in ten active vehicles is waiting for a driver.
        const hasDriver = lifecycle === "active" && !maintenance && !r.chance(0.1);
        await tx.insert(vehicles).values({
          id,
          tenantId,
          vendorId: vId,
          registrationNumber: reg,
          vehicleType: m.type,
          make: m.make,
          model: m.model,
          year,
          capacityTonnes: m.capacity,
          fuelType: "diesel",
          tankCapacityLitres: m.tank,
          chassisNumber: `MAT${r.int(100000, 999999)}${String.fromCharCode(65 + r.int(0, 25))}${r.int(10000, 99999)}`,
          engineNumber: `E${r.int(1000000, 9999999)}`,
          ownership: p.code === "MRF" ? "owned" : r.pick(["owned", "attached", "leased"]),
          purchaseDate: `${year}-0${r.int(1, 9)}-15`,
          purchasePrice: String(r.int(18, 48) * 100000) + ".00",
          odometerKm: String((2026 - year) * r.int(45, 95) * 1000 + r.int(0, 999)) + ".0",
          odometerUpdatedAt: now,
          lifecycleStatus: lifecycle,
          operationalStatus: maintenance ? "maintenance" : hasDriver ? "assigned" : "available",
        });
        result.vehicles++;

        if (hasDriver) {
          await tx.insert(vehicleDriverAssignments).values({
            id: uuidv7(), tenantId, vendorId: vId, vehicleId: id, driverId: driverIds[i]!,
            startsAt: new Date(today.getTime() - r.int(20, 400) * DAY), reason: "Regular driver",
          });
        }

        // GPS on almost every vehicle, fuel sensors on most heavy ones.
        if (r.chance(0.95)) {
          const devId = uuidv7();
          await tx.insert(devices).values({ id: devId, tenantId, vendorId: vId, kind: "gps", provider: "mockgps", identifier: imei(r), model: "FMB920", simNumber: `8991${r.int(10000000, 99999999)}`, simProvider: r.pick(["Airtel IoT", "Jio IoT", "Vi IoT"]), status: "installed" });
          await tx.insert(deviceAssignments).values({ id: uuidv7(), tenantId, vendorId: vId, deviceId: devId, deviceKind: "gps", vehicleId: id, startsAt: new Date(today.getTime() - r.int(30, 600) * DAY) });
          result.devices++;
        }
        if (m.type !== "lcv" && r.chance(0.75)) {
          const devId = uuidv7();
          await tx.insert(devices).values({ id: devId, tenantId, vendorId: vId, kind: "fuel_sensor", provider: "mockfuel", identifier: `FS-${tag}-${p.code}-${String(i + 1).padStart(3, "0")}`, model: "Capacitive 1000mm", sensorType: "capacitive", tankCapacityLitres: m.tank, status: "installed" });
          await tx.insert(deviceAssignments).values({ id: uuidv7(), tenantId, vendorId: vId, deviceId: devId, deviceKind: "fuel_sensor", vehicleId: id, startsAt: new Date(today.getTime() - r.int(30, 600) * DAY) });
          result.devices++;
        }

        // Vehicle documents with a realistic spread of expiry situations.
        const docs: [string, number | null, number][] = [
          ["rc", 15 * 365, 0],
          ["insurance", 365, 0.08],
          ["puc", 180, 0.12],
          ["fitness", 730, 0.06],
          ["permit_national", 5 * 365, 0.03],
        ];
        for (const [docType, validity, riskOfProblem] of docs) {
          if (docType === "puc" && r.chance(0.05)) continue; // missing PUC on a few vehicles
          const roll = r.next();
          const expiresIn = roll < riskOfProblem / 2 ? -r.int(3, 90) : roll < riskOfProblem ? r.int(1, 28) : r.int(35, Math.max(40, (validity ?? 365) - 10));
          const issuedOn = days(expiresIn - (validity ?? 365));
          await tx.insert(documents).values({
            id: uuidv7(), tenantId, vendorId: vId, ownerType: "vehicle", ownerId: id, docType,
            number: `${docType.toUpperCase().slice(0, 3)}${r.int(1000000, 9999999)}`, issuedOn, expiresOn: days(expiresIn),
            issuingAuthority: docType === "insurance" ? "Suraksha General Insurance" : `RTO ${p.state}`,
          });
          result.documents++;
        }
      }
    }

    // Spare devices in stock.
    for (let i = 0; i < 5; i++) {
      await tx.insert(devices).values({ id: uuidv7(), tenantId, kind: "gps", provider: "mockgps", identifier: imei(r), model: "FMB920", status: "in_stock" });
      result.devices++;
    }
    for (let i = 0; i < 3; i++) {
      await tx.insert(devices).values({ id: uuidv7(), tenantId, kind: "fuel_sensor", provider: "mockfuel", identifier: `FS-${tag}-STOCK-${i + 1}`, model: "Capacitive 1000mm", sensorType: "capacitive", status: "in_stock" });
      result.devices++;
    }
    return result;
  });
}

/**
 * Link the demo driver sign-in account to the first MRF driver so the driver app has a profile.
 * Idempotent; safe to run on every seed.
 */
export async function linkDemoDriver(db: Database, tenantId: string, phone: string): Promise<boolean> {
  const user = (await db.select().from(users).where(eq(users.phone, phone)))[0];
  if (!user) return false;
  const linked = await db.select({ id: drivers.id }).from(drivers).where(and(eq(drivers.tenantId, tenantId), eq(drivers.userId, user.id)));
  if (linked.length) return false;
  const target = (await db.select({ id: drivers.id }).from(drivers).where(and(eq(drivers.tenantId, tenantId), eq(drivers.code, "MRF-D001"), isNull(drivers.userId))))[0];
  if (!target) return false;
  await db.update(drivers).set({ userId: user.id, phone: user.phone!, name: user.name }).where(eq(drivers.id, target.id));
  return true;
}

const BRANCHES = [
  { code: "MUM", name: "Mumbai HQ", city: "Mumbai", state: "Maharashtra", vendor: null },
  { code: "CHN", name: "Chennai", city: "Chennai", state: "Tamil Nadu", vendor: "MRF" },
  { code: "PNQ", name: "Pune", city: "Pune", state: "Maharashtra", vendor: "MILK" },
  { code: "BLR", name: "Bengaluru", city: "Bengaluru", state: "Karnataka", vendor: "APOLLO" },
  { code: "COK", name: "Kochi", city: "Kochi", state: "Kerala", vendor: "STOBIN" },
] as const;

/** Demo branches; vehicles and drivers without a branch get their vendor's home branch. Idempotent. */
export async function seedBranches(db: Database, tenantId: string): Promise<number> {
  let created = 0;
  for (const b of BRANCHES) {
    const existing = (await db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.code, b.code))))[0];
    let id = existing?.id;
    if (!id) {
      id = uuidv7();
      await db.insert(branches).values({ id, tenantId, code: b.code, name: b.name, address: { city: b.city, state: b.state, country: "IN" } });
      created++;
    }
    if (!b.vendor) continue;
    const vendor = (await db.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.code, b.vendor))))[0];
    if (!vendor) continue;
    await db.update(vehicles).set({ branchId: id }).where(and(eq(vehicles.vendorId, vendor.id), isNull(vehicles.branchId)));
    await db.update(drivers).set({ branchId: id }).where(and(eq(drivers.vendorId, vendor.id), isNull(drivers.branchId)));
  }
  return created;
}
