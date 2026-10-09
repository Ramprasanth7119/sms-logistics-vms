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
  ClipboardList,
  HandCoins,
  FileUp,
  BadgeIndianRupee,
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
  /** Not in the sidebar: reached from the top bar (user menu, sync status, bell). Kept for page titles. */
  hidden?: boolean;
}

export interface NavSection {
  title: string;
  items: NavItem[];
  /** Folded under "More" until opened: tools used now and then, not every day. */
  secondary?: boolean;
}

/**
 * Sidebar for day-to-day fleet operations: what operations, accounts and fleet staff use every day
 * stays visible; set-up and occasional tools sit under "More". Nothing is removed — every page
 * keeps its address, and the search (Ctrl K) finds them all.
 */
export const NAV: NavSection[] = [
  {
    title: "Today",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Daily board", href: "/board", icon: ClipboardList, permission: "trip.read" },
      { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
      { label: "Advances", href: "/advances", icon: HandCoins, permission: "advance.read" },
    ],
  },
  {
    title: "Fleet",
    items: [
      { label: "Vehicles", href: "/vehicles", icon: Car, permission: "vehicle.read" },
      { label: "Drivers", href: "/drivers", icon: UserSquare2, permission: "driver.read" },
      { label: "Documents", href: "/documents", icon: FileText, permission: "document.read" },
      { label: "Fuel & mileage", href: "/fuel", icon: Fuel, permission: ["fuel.read", "fuel.create"] },
      { label: "Maintenance", href: "/maintenance", icon: Wrench, permission: "maintenance.read" },
    ],
  },
  {
    title: "Money & reports",
    items: [
      { label: "Expenses & income", href: "/finance", icon: Wallet, permission: "finance.read" },
      { label: "Reports", href: "/reports", icon: BarChart3, permission: "report.read" },
    ],
  },
  {
    title: "Admin",
    items: [
      { label: "Data import & documents", href: "/imports", icon: FileUp, permission: "data.import" },
      { label: "Users & access", href: "/organization/users", icon: Users, permission: "user.read" },
      { label: "Tenants", href: "/platform/tenants", icon: Gauge, platformOnly: true },
    ],
  },
  {
    title: "More",
    secondary: true,
    items: [
      { label: "Rate card", href: "/rates", icon: BadgeIndianRupee, permission: "trip.read" },
      { label: "Customers", href: "/customers", icon: Building2, permission: "customer.read" },
      { label: "Vendors / fleets", href: "/vendors", icon: Handshake, permission: "vendor.read" },
      { label: "Suppliers", href: "/suppliers", icon: Store, permission: "supplier.read" },
      { label: "Billing & GST", href: "/billing", icon: Receipt, permission: "finance.read" },
      { label: "Analytics", href: "/analytics", icon: LineChart, permission: ["report.read"] },
      { label: "Live tracking", href: "/tracking", icon: MapPinned, permission: "tracking.read" },
      { label: "Geofences", href: "/geofences", icon: Hexagon, permission: "geofence.read" },
      { label: "GPS devices", href: "/devices", icon: Cpu, permission: "device.read" },
      { label: "GPS & integrations", href: "/settings/gps", icon: Satellite, permission: ["tracking.read", "device.read"] },
      { label: "Alert rules", href: "/settings/alerts", icon: BellRing, permission: ["alert.manage", "notification.manage"] },
      { label: "Branches", href: "/settings/branches", icon: Building },
      { label: "Audit log", href: "/audit", icon: ScrollText, permission: "audit.read" },
    ],
  },
  {
    title: "Top bar",
    items: [
      { label: "Alerts", href: "/alerts", icon: Bell, permission: "alert.read", hidden: true },
      { label: "Sync center", href: "/sync", icon: CloudCog, hidden: true },
      { label: "Security", href: "/settings/security", icon: ShieldCheck, hidden: true },
      { label: "Appearance", href: "/settings/appearance", icon: Palette, hidden: true },
    ],
  },
];

/** May this user open the page (permission, platform role)? Hidden items count: they are pages too. */
export function canOpen(item: NavItem, can: (p: Permission | Permission[]) => boolean, isPlatformAdmin: boolean): boolean {
  if (item.platformOnly) return isPlatformAdmin;
  if (!item.permission) return true;
  return (Array.isArray(item.permission) ? item.permission : [item.permission]).some((p) => can(p));
}

export function visibleNav(can: (p: Permission | Permission[]) => boolean, isPlatformAdmin: boolean, hasTenant: boolean): NavSection[] {
  return NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.hidden) return false;
      if (item.platformOnly) return isPlatformAdmin;
      if (!hasTenant) return false;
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
  return "SMS Logistics VMS";
}
