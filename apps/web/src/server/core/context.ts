import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Permission, ScopeType } from "@vms/permissions";
import { TENANT_PERMISSIONS } from "@vms/permissions";

// Port of apps/api/src/common/context/{request-context,system-context}.ts.
// `dataMode`: kept as a single value ("live"); every request uses the organization's database.

export type DataMode = "live";

/** The authenticated caller, resolved by the router for every non-public request. */
export interface AuthContext {
  userId: string;
  userName: string;
  sessionId: string;
  isPlatformAdmin: boolean;
  mfaVerified: boolean;
  /** Null for platform admins who are not members of any tenant. */
  tenantId: string | null;
  membershipId: string | null;
  roleKey: string | null;
  scope: ScopeType | null;
  vendorIds: string[];
  /** Customer scope only: the customers (and their children) whose trips this login sees. Empty means nothing. */
  customerIds: string[];
  /** Desk scope only: those of `customerIds` that are 3PL clients, not under MRF, Apollo or Apollo DC. Their 3PL trips are this login's work. */
  externalCustomerIds?: string[];
  permissions: ReadonlySet<Permission>;
  /** Background processing on behalf of the tenant (GPS engine): audited as "system", no user row. */
  system?: boolean;
}

export interface RequestContext {
  correlationId: string;
  ip: string | null;
  userAgent: string | null;
  auth: AuthContext | null;
  dataMode: DataMode;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return storage.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
  require(): RequestContext {
    const ctx = storage.getStore();
    if (!ctx) throw new Error("No request context is active");
    return ctx;
  },
  setAuth(auth: AuthContext): void {
    requestContext.require().auth = auth;
  },
};

/** The authenticated caller; throws 401 semantics are the router's job, this is for services. */
export function currentAuth(): AuthContext {
  const auth = requestContext.get()?.auth;
  if (!auth) throw new Error("No authenticated caller in this context");
  return auth;
}

const SYSTEM_USER = "00000000-0000-0000-0000-000000000000";

/** Background processing on behalf of one tenant. Tenant scoping still applies. Audited as "system". */
export function systemAuth(tenantId: string, name: string): AuthContext {
  return {
    userId: SYSTEM_USER,
    userName: name,
    sessionId: "",
    isPlatformAdmin: false,
    mfaVerified: true,
    tenantId,
    membershipId: null,
    roleKey: null,
    scope: "tenant",
    vendorIds: [],
    customerIds: [],
    permissions: new Set(TENANT_PERMISSIONS),
    system: true,
  };
}

export function runAsSystem<T>(tenantId: string, name: string, fn: () => Promise<T>, dataMode: DataMode = "live"): Promise<T> {
  return requestContext.run({ correlationId: randomUUID(), ip: null, userAgent: null, auth: systemAuth(tenantId, name), dataMode }, fn);
}

/** A context with no caller (jobs that only touch global collections, seeding). */
export function runUnauthenticated<T>(fn: () => Promise<T>, dataMode: DataMode = "live"): Promise<T> {
  return requestContext.run({ correlationId: randomUUID(), ip: null, userAgent: null, auth: null, dataMode }, fn);
}
