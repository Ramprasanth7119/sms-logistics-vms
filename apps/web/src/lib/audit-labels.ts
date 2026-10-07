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
  "vehicle.created": "added a vehicle",
  "vehicle.updated": "edited a vehicle",
  "vehicle.status_changed": "changed a vehicle's status",
  "vehicle.vendor_changed": "moved a vehicle to another vendor",
  "vehicle.driver_assigned": "assigned a driver to a vehicle",
  "vehicle.driver_unassigned": "ended a driver assignment",
  "driver.created": "added a driver",
  "driver.updated": "edited a driver",
  "driver.app_access_granted": "gave a driver app access",
  "driver.app_access_revoked": "removed a driver's app access",
  "device.created": "registered a device",
  "device.updated": "edited a device",
  "device.installed": "installed a device",
  "device.removed": "removed a device",
  "document.created": "added a document",
  "document.updated": "edited a document",
  "document.renewed": "renewed a document",
  "document.deleted": "deleted a document",
  "vendor.created": "added a vendor",
  "vendor.updated": "edited a vendor",
  "customer.created": "added a customer",
  "customer.updated": "edited a customer",
  "supplier.created": "added a supplier",
  "supplier.updated": "edited a supplier",
  "branch.created": "added a branch",
  "branch.updated": "edited a branch",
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
