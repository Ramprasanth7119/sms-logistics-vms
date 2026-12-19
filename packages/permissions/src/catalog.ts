/**
 * Permission catalog — the single source of truth for every permission key in VMS.
 *
 * Keys are stable identifiers stored in the database (role_permissions) and checked by
 * the API guards. Never rename a key; deprecate it and add a new one instead.
 */
export const PERMISSIONS = {
  // Platform (platform admins only — never granted through a tenant role)
  "platform.tenant.read": { module: "platform", description: "View tenants on the platform" },
  "platform.tenant.manage": { module: "platform", description: "Create, suspend and configure tenants" },

  // Tenant administration
  "tenant.settings.read": { module: "tenant", description: "View organization settings" },
  "tenant.settings.update": { module: "tenant", description: "Change organization settings" },
  "user.read": { module: "user", description: "View users and their access" },
  "user.manage": { module: "user", description: "Invite users, change roles and deactivate users" },
  "role.read": { module: "role", description: "View roles and permissions" },
  "audit.read": { module: "audit", description: "View the audit log" },
  "file.upload": { module: "file", description: "Upload files and attachments" },
  "file.read": { module: "file", description: "Download files and attachments" },

  // Client portal: a customer's own trips and payment status (no money amounts)
  "client_trip.read": { module: "client", description: "View your own trips and their payment status (client portal)" },

  // Master data
  "vendor.read": { module: "vendor", description: "View vendors" },
  "vendor.create": { module: "vendor", description: "Create vendors" },
  "vendor.update": { module: "vendor", description: "Edit vendors" },
  "vendor.delete": { module: "vendor", description: "Archive vendors" },
  "customer.read": { module: "customer", description: "View customers, contracts and rate cards" },
  "customer.manage": { module: "customer", description: "Manage customers, contracts and rate cards" },
  "supplier.read": { module: "supplier", description: "View suppliers" },
  "supplier.manage": { module: "supplier", description: "Manage suppliers" },
  "vehicle.read": { module: "vehicle", description: "View vehicles and Vehicle 360" },
  "vehicle.create": { module: "vehicle", description: "Create vehicles" },
  "vehicle.update": { module: "vehicle", description: "Edit vehicles" },
  "vehicle.delete": { module: "vehicle", description: "Deactivate or archive vehicles" },
  "vehicle.assign": { module: "vehicle", description: "Assign drivers, vendors and devices to vehicles" },
  "driver.read": { module: "driver", description: "View drivers" },
  "driver.create": { module: "driver", description: "Create drivers" },
  "driver.update": { module: "driver", description: "Edit drivers" },
  "driver.delete": { module: "driver", description: "Deactivate drivers" },
  "device.read": { module: "device", description: "View GPS devices and fuel sensors" },
  "device.manage": { module: "device", description: "Register and assign GPS devices and fuel sensors" },
  "document.read": { module: "document", description: "View vehicle and driver documents" },
  "document.manage": { module: "document", description: "Upload and update documents" },

  // Operations
  "trip.read": { module: "trip", description: "View trips" },
  "trip.create": { module: "trip", description: "Create trips" },
  "trip.update": { module: "trip", description: "Edit trips" },
  "trip.assign": { module: "trip", description: "Assign vehicles and drivers, dispatch trips" },
  "trip.start": { module: "trip", description: "Start trips" },
  "trip.complete": { module: "trip", description: "Mark arrival and complete trips" },
  "trip.cancel": { module: "trip", description: "Cancel, hold or abort trips" },
  "trip.swap_vehicle": { module: "trip", description: "Swap the vehicle on a running trip" },
  "tracking.read": { module: "tracking", description: "View live tracking and GPS history" },
  "geofence.read": { module: "geofence", description: "View geofences" },
  "geofence.manage": { module: "geofence", description: "Create and edit geofences" },
  "fuel.read": { module: "fuel", description: "View fuel records and efficiency" },
  "fuel.create": { module: "fuel", description: "Record fuel transactions" },
  "fuel.approve": { module: "fuel", description: "Approve fuel transactions" },
  "maintenance.read": { module: "maintenance", description: "View maintenance and work orders" },
  "maintenance.manage": { module: "maintenance", description: "Manage maintenance plans and work orders" },

  // Finance
  "finance.read": { module: "finance", description: "View expenses, income and P&L" },
  "finance.create": { module: "finance", description: "Record expenses and income" },
  "finance.approve": { module: "finance", description: "Approve financial entries" },
  "finance.post": { module: "finance", description: "Post financial entries to the ledger" },
  "finance.period_close": { module: "finance", description: "Close and reopen accounting periods" },
  "invoice.manage": { module: "finance", description: "Create and issue invoices" },
  "payment.manage": { module: "finance", description: "Record payments and receipts" },
  "advance.read": { module: "advance", description: "View driver advances and driver advance statements" },
  "advance.request": { module: "advance", description: "Raise driver advance requests" },
  "advance.pay": { module: "advance", description: "Pay or reject driver advance requests, approve settlements and record recoveries (accounts)" },
  "advance.own": { module: "advance", description: "See your own advances, acknowledge them, raise queries and submit settlements (drivers)" },
  "data.import": { module: "settings", description: "Import bookings, indents and trucks from Excel" },
  "rate.manage": { module: "finance", description: "Maintain the lane rate card (freight, loading, unloading per lane)" },

  // Alerts, reports
  "alert.read": { module: "alert", description: "View alerts" },
  "alert.acknowledge": { module: "alert", description: "Acknowledge and resolve alerts" },
  "alert.manage": { module: "alert", description: "Configure alert rules" },
  "notification.manage": { module: "alert", description: "Configure notification channels and recipients" },
  "report.read": { module: "report", description: "View reports and dashboards" },
  "report.export": { module: "report", description: "Export reports (PDF, Excel, CSV)" },
} as const satisfies Record<string, { module: string; description: string }>;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const PLATFORM_PERMISSIONS = ALL_PERMISSIONS.filter((p) => p.startsWith("platform."));

/** Every permission a tenant role may hold (platform permissions are excluded). */
export const TENANT_PERMISSIONS = ALL_PERMISSIONS.filter((p) => !p.startsWith("platform."));

export function isPermission(value: string): value is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}
