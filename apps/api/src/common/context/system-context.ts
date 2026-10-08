import { randomUUID } from "node:crypto";
import { TENANT_PERMISSIONS } from "@vms/permissions";
import { type AuthContext, requestContext } from "./request-context";

const SYSTEM_USER = "00000000-0000-0000-0000-000000000000";

/**
 * Background processing on behalf of one tenant (GPS engine, scheduled jobs). Row-level security
 * still applies: the work sees only that tenant's data. Audited as "system".
 */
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
    permissions: new Set(TENANT_PERMISSIONS),
    system: true,
  };
}

export function runAsSystem<T>(tenantId: string, name: string, fn: () => Promise<T>): Promise<T> {
  return requestContext.run({ correlationId: randomUUID(), ip: null, userAgent: null, auth: systemAuth(tenantId, name) }, fn);
}
