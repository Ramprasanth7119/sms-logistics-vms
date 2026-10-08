import type { Permission } from "@vms/permissions";
import {
  BarChart3,
  LineChart,
  Bell,
  BellRing,
  Building2,
  Car,
  FileText,
  Fuel,
  Gauge,
  Handshake,
  LayoutDashboard,
  type LucideIcon,
  MapPinned,
  Palette,
  Receipt,
  Route,
  ScrollText,
  ShieldCheck,
  Users,
  UserSquare2,
  Wrench,
  Wallet,
  Hexagon,
  Cpu,
  Store,
  Building,
  CloudCog,
  Satellite,
} from "lucide-react";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Required permission (any of). Omit for every signed-in user. */
  permission?: Permission | Permission[];
  platformOnly?: boolean;
  /** Not built yet: shown disabled with the phase that delivers it. */
  phase?: number;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    title: "Overview",
    items: [{ label: "Dashboard", href: "/dashboard", icon: LayoutDashboard }],
  },
  {
    title: "Operations",
    items: [
      { label: "Live tracking", href: "/tracking", icon: MapPinned, permission: "tracking.read" },
      { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
      { label: "Geofences", href: "/geofences", icon: Hexagon, permission: "geofence.read" },
    ],
  },
  {
    title: "Fleet",
    items: [
      { label: "Vehicles", href: "/vehicles", icon: Car, permission: "vehicle.read" },
      { label: "Drivers", href: "/drivers", icon: UserSquare2, permission: "driver.read" },
      { label: "Vendors", href: "/vendors", icon: Handshake, permission: "vendor.read" },
      { label: "Devices", href: "/devices", icon: Cpu, permission: "device.read" },
      { label: "Documents", href: "/documents", icon: FileText, permission: "document.read" },
    ],
  },
  {
    title: "Partners",
    items: [
      { label: "Customers", href: "/customers", icon: Building2, permission: "customer.read" },
      { label: "Suppliers", href: "/suppliers", icon: Store, permission: "supplier.read" },
    ],
  },
  {
    title: "Fleet care",
    items: [
      { label: "Fuel & mileage", href: "/fuel", icon: Fuel, permission: ["fuel.read", "fuel.create"] },
      { label: "Maintenance", href: "/maintenance", icon: Wrench, permission: "maintenance.read" },
    ],
  },
  {
    title: "Finance",
    items: [
      { label: "Expenses & income", href: "/finance", icon: Wallet, permission: "finance.read" },
      { label: "Billing & GST", href: "/billing", icon: Receipt, permission: "finance.read" },
    ],
  },
  {
    title: "Insights",
    items: [
      { label: "Analytics", href: "/analytics", icon: LineChart, permission: ["report.read"] },
      { label: "Reports", href: "/reports", icon: BarChart3, permission: "report.read" },
      { label: "Alerts", href: "/alerts", icon: Bell, permission: "alert.read" },
    ],
  },
  {
    title: "Administration",
    items: [
      { label: "Users & access", href: "/organization/users", icon: Users, permission: "user.read" },
      { label: "Audit log", href: "/audit", icon: ScrollText, permission: "audit.read" },
      { label: "Tenants", href: "/platform/tenants", icon: Gauge, platformOnly: true },
    ],
  },
  {
    title: "Settings",
    items: [
      { label: "Security", href: "/settings/security", icon: ShieldCheck },
      { label: "Appearance", href: "/settings/appearance", icon: Palette },
      { label: "Branches", href: "/settings/branches", icon: Building },
      { label: "GPS & integrations", href: "/settings/gps", icon: Satellite, permission: ["tracking.read", "device.read"] },
      { label: "Alerts & notifications", href: "/settings/alerts", icon: BellRing, permission: ["alert.manage", "notification.manage"] },
      { label: "Sync center", href: "/sync", icon: CloudCog },
    ],
  },
];

export function visibleNav(can: (p: Permission | Permission[]) => boolean, isPlatformAdmin: boolean, hasTenant: boolean): NavSection[] {
  return NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.platformOnly) return isPlatformAdmin;
      if (!hasTenant && item.href !== "/settings/security" && item.href !== "/settings/appearance") return false;
      if (!item.permission) return true;
      const perms = Array.isArray(item.permission) ? item.permission : [item.permission];
      return perms.some((p) => can(p));
    }),
  })).filter((s) => s.items.length > 0);
}

export function titleFor(pathname: string): string {
  for (const section of NAV) {
    for (const item of section.items) {
      if (pathname === item.href || pathname.startsWith(`${item.href}/`)) return item.label;
    }
  }
  return "VMS";
}
