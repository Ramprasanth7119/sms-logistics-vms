import "server-only";
import { requestContext } from "../../core/context";
import { env } from "../../core/env";

/** MFA is enforced for privileged roles, except in Demo Data mode (shared sample accounts, no real data). */
export function mfaEnforced(): boolean {
  return env().MFA_ENFORCEMENT;
}
