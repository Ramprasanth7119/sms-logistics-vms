import argon2 from "argon2";
import { and, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "@vms/domain";
import type { ScopeType, SystemRoleKey } from "@vms/permissions";
import type { Database } from "../client";
import { membershipVendors, memberships, roles, tenants, users, vendors } from "../schema";

export interface SeedOptions {
  /** Password for every seeded user. Never used outside development/demo environments. */
  password: string;
  tenantSlug?: string;
  tenantName?: string;
  /** Email domain for seeded users — lets tests create several independent tenants. */
  emailDomain?: string;
  /** Prefix for seeded phone numbers (default "+9198000"). */
  phonePrefix?: string;
}

export interface SeedResult {
  tenantId: string;
  created: boolean;
  vendorIds: Record<string, string>;
  users: { email: string | null; phone: string | null; role: string }[];
}

/** Demo vendors from the specification (spec 01 §9, spec 18). */
const DEMO_VENDORS = [
  { code: "MRF", name: "MRF", legalName: "MRF Logistics Pvt Ltd", gstin: "33AABCM1234F1Z5", city: "Chennai", state: "Tamil Nadu" },
  { code: "MILK", name: "Milk", legalName: "Milk Transport Co", gstin: "27AABCM5678G1Z2", city: "Pune", state: "Maharashtra" },
  { code: "APOLLO", name: "Apollo", legalName: "Apollo Fleet Services LLP", gstin: "29AAFCA4321H1Z8", city: "Bengaluru", state: "Karnataka" },
  { code: "STOBIN", name: "Saint Tobin", legalName: "Saint Tobin Carriers", gstin: "32AAKFS8765J1Z4", city: "Kochi", state: "Kerala" },
] as const;

interface DemoUser {
  name: string;
  email?: string;
  phone?: string;
  role: SystemRoleKey | "platform_admin";
  scope?: ScopeType;
  vendors?: (typeof DEMO_VENDORS)[number]["code"][];
}

const DEMO_USERS: DemoUser[] = [
  { name: "Platform Admin", email: "platform@vone.demo", role: "platform_admin" },
  { name: "Asha Raman", email: "admin@vone.demo", role: "tenant_admin", scope: "tenant" },
  { name: "Vikram Iyer", email: "ops@vone.demo", role: "operations_manager", scope: "tenant" },
  { name: "Neha Kulkarni", email: "fleet@vone.demo", role: "fleet_manager", scope: "tenant" },
  { name: "Ramesh Gupta", email: "finance@vone.demo", role: "finance_manager", scope: "tenant" },
  { name: "Divya Menon", email: "viewer@vone.demo", role: "viewer", scope: "tenant" },
  { name: "Karthik Subramanian", email: "mrf.admin@vone.demo", role: "vendor_admin", scope: "vendor", vendors: ["MRF"] },
  { name: "Priya Nair", email: "mrf.ops@vone.demo", role: "vendor_operator", scope: "vendor", vendors: ["MRF"] },
  { name: "Sanjay Patil", email: "milk.admin@vone.demo", role: "vendor_admin", scope: "vendor", vendors: ["MILK"] },
  { name: "Murugan Selvam", phone: "+919800000001", role: "driver", scope: "self", vendors: ["MRF"] },
];

/**
 * Seed the demo tenant described in the specification. Idempotent: if the tenant already
 * exists nothing is changed. Must be run with the owner connection (bypasses RLS).
 */
export async function seedDemo(db: Database, options: SeedOptions): Promise<SeedResult> {
  const slug = options.tenantSlug ?? "vone-demo";
  const existing = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
  if (existing[0]) {
    const rows = await db.select({ id: vendors.id, code: vendors.code }).from(vendors).where(eq(vendors.tenantId, existing[0].id));
    return {
      tenantId: existing[0].id,
      created: false,
      vendorIds: Object.fromEntries(rows.map((r) => [r.code, r.id])),
      users: [],
    };
  }

  const passwordHash = await argon2.hash(options.password, { type: argon2.argon2id });
  const tenantId = uuidv7();

  const domain = options.emailDomain ?? "vone.demo";
  const phonePrefix = options.phonePrefix ?? "+9198000";
  const demoUsers = DEMO_USERS.map((u) => ({
    ...u,
    email: u.email?.replace("@vone.demo", `@${domain}`),
    phone: u.phone?.replace("+9198000", phonePrefix),
  }));

  return db.transaction(async (tx) => {
    await tx.insert(tenants).values({
      id: tenantId,
      name: options.tenantName ?? "V One Logistics (Demo)",
      slug,
      countryCode: "IN",
      currency: "INR",
      timezone: "Asia/Kolkata",
    });

    const vendorIds: Record<string, string> = {};
    for (const v of DEMO_VENDORS) {
      const id = uuidv7();
      vendorIds[v.code] = id;
      await tx.insert(vendors).values({
        id,
        tenantId,
        code: v.code,
        name: v.name,
        legalName: v.legalName,
        gstin: v.gstin,
        address: { city: v.city, state: v.state, country: "IN" },
      });
    }

    const roleRows = await tx.select({ id: roles.id, key: roles.key }).from(roles).where(isNull(roles.tenantId));
    const roleId = (key: string) => {
      const row = roleRows.find((r) => r.key === key);
      if (!row) throw new Error(`System role ${key} missing — run migrations first`);
      return row.id;
    };

    const seeded: SeedResult["users"] = [];
    for (const u of demoUsers) {
      const email = u.email ?? null;
      const phone = u.phone ?? null;
      let userId: string;
      const found = email
        ? await tx.select({ id: users.id }).from(users).where(eq(users.email, email))
        : await tx.select({ id: users.id }).from(users).where(eq(users.phone, phone!));
      if (found[0]) {
        userId = found[0].id;
      } else {
        userId = uuidv7();
        await tx.insert(users).values({
          id: userId,
          name: u.name,
          email,
          phone,
          // Phone-only users (drivers) sign in with OTP and have no password.
          passwordHash: email ? passwordHash : null,
          isPlatformAdmin: u.role === "platform_admin",
          passwordChangedAt: new Date(),
        });
      }
      seeded.push({ email, phone, role: u.role });
      if (u.role === "platform_admin") continue;

      const membershipId = uuidv7();
      await tx.insert(memberships).values({
        id: membershipId,
        tenantId,
        userId,
        roleId: roleId(u.role),
        scopeType: u.scope ?? "tenant",
        status: "active",
      });
      for (const code of u.vendors ?? []) {
        await tx.insert(membershipVendors).values({ tenantId, membershipId, vendorId: vendorIds[code]! });
      }
    }

    // Sanity check: every vendor-scoped membership has at least one vendor.
    const orphan = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .leftJoin(membershipVendors, eq(membershipVendors.membershipId, memberships.id))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.scopeType, "vendor"), isNull(membershipVendors.vendorId)));
    if (orphan.length > 0) throw new Error("Seed produced vendor-scoped memberships without vendors");

    return { tenantId, created: true, vendorIds, users: seeded };
  });
}
