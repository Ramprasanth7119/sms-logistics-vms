/** Human-readable phrases for audit actions (shown as "<actor> <phrase>"). */
const LABELS: Record<string, string> = {
  "auth.login": "signed in",
  "auth.logout": "signed out",
  "auth.login_failed": "failed to sign in",
  "auth.account_locked": "was locked out after repeated failed sign-ins",
  "auth.mfa_failed": "entered an invalid two-factor code",
  "auth.mfa_enabled": "turned on two-factor authentication",
  "auth.mfa_disabled": "turned off two-factor authentication",
  "auth.password_changed": "changed their password",
  "auth.password_reset": "reset their password",
  "auth.invite_accepted": "accepted an invitation",
  "auth.tenant_switched": "switched organization",
  "auth.refresh_token_reuse": "had a session revoked (token reuse detected)",
  "membership.created": "gave a user access",
  "membership.updated": "changed a user's access",
  "membership.invite_resent": "resent an invitation",
  "file.uploaded": "uploaded a file",
  "file.rejected": "had an upload rejected",
  "tenant.created": "created the organization",
};

export function describeAction(action: string): string {
  return LABELS[action] ?? action.replace(/[._]/g, " ");
}

export function actionCategory(action: string): "security" | "access" | "files" | "other" {
  if (action.startsWith("auth.")) return "security";
  if (action.startsWith("membership.") || action.startsWith("user.")) return "access";
  if (action.startsWith("file.")) return "files";
  return "other";
}
