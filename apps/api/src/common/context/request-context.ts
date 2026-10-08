import { AsyncLocalStorage } from "node:async_hooks";
import type { Permission, ScopeType } from "@vms/permissions";

/** The authenticated caller, resolved by AuthGuard for every non-public request. */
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
  permissions: ReadonlySet<Permission>;
  /** Background processing on behalf of the tenant (GPS engine): audited as "system", no user row. */
  system?: boolean;
}

export interface RequestContext {
  correlationId: string;
  ip: string | null;
  userAgent: string | null;
  auth: AuthContext | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return storage.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
  /** The current context. Throws outside a request (e.g. in a job without a context). */
  require(): RequestContext {
    const ctx = storage.getStore();
    if (!ctx) throw new Error("No request context is active");
    return ctx;
  },
  setAuth(auth: AuthContext): void {
    requestContext.require().auth = auth;
  },
};
