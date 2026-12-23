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
  Download,
  PieChart,
  CreditCard,
  Table2,
  Milk,
  Eye,
  Milestone,
  Snowflake,
  Sparkles,
  Container,
  LayoutGrid,
  BrainCircuit,
  FileSpreadsheet,
  Scale,
  Siren,
  SlidersHorizontal,
  TrendingUp,
  Truck,
  UsersRound,
  Waypoints,
} from "lucide-react";
import { MILK_ANALYSIS_PATH, MILK_HOME, isMilkMoneyPath, isMilkPath } from "@/lib/milk/access";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Required permission (any of). Omit for every signed-in user. */
  permission?: Permission | Permission[];
  platformOnly?: boolean;
  /** Not built yet: shown disabled with the phase that delivers it. */
  phase?: number;
  /** Milk section page: shown only to logins that may see Milk (lib/milk/access.ts canSeeMilk). */
  milk?: boolean;
  /** A Milk page with amounts: the Tenant Admin only (lib/milk/access.ts canSeeMilkMoney). */
  money?: boolean;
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
 * Sidebar grouped by job: Operations (the day's work, advances), Fleet (vehicles, drivers, compliance,
 * fuel), Analytics, Data (Excel imports) and Admin. Expenses, billing and the finance dashboard belong
 * to the Finance portal (FINANCE_NAV, the finance role's own login and menu).
 * Set-up and occasional tools sit under "More". Every page keeps its address, and the search
 * (Ctrl K) finds them all.
 */
/**
 * The Milk section (demo data for now), in two groups: the day's running of the milk fleet, and the
 * reports and analysis. In the Milk desk's menu; each item is shown only when canSeeMilk says so
 * (the admin-only pages, marked `money`, never to a desk), and the pages check it again. The first
 * two items are also the Milk desk's phone tabs (bottom-nav.tsx). The admin's menu has only
 * MILK_ADMIN.
 */
export const MILK_SECTION: NavSection = {
  title: "Milk",
  items: [
    { label: "Command Center", href: MILK_HOME, icon: LayoutGrid, milk: true },
    { label: "Live tracking", href: `${MILK_HOME}/tracking`, icon: Milk, milk: true },
    { label: "Alerts", href: `${MILK_HOME}/alerts`, icon: Siren, milk: true },
    { label: "Milk trips", href: `${MILK_HOME}/trips`, icon: Waypoints, milk: true },
    { label: "Cold chain", href: `${MILK_HOME}/cold-chain`, icon: Snowflake, milk: true },
    { label: "Fuel and mileage", href: `${MILK_HOME}/fuel`, icon: Fuel, milk: true },
    { label: "Tankers", href: `${MILK_HOME}/tankers`, icon: Container, milk: true },
    { label: "Fleet", href: `${MILK_HOME}/fleet`, icon: Truck, milk: true },
    { label: "Drivers", href: `${MILK_HOME}/drivers`, icon: UsersRound, milk: true },
    { label: "Maintenance", href: `${MILK_HOME}/maintenance`, icon: Wrench, milk: true },
    { label: "Add entries", href: `${MILK_HOME}/entries`, icon: ClipboardList, milk: true },
  ],
};

export const MILK_ANALYSIS: NavSection = {
  title: "Milk analysis",
  items: [
    { label: "Daily report", href: `${MILK_HOME}/report`, icon: Sparkles, milk: true },
    { label: "AI intelligence", href: `${MILK_HOME}/intelligence`, icon: BrainCircuit, milk: true },
    { label: "Milk reports", href: `${MILK_HOME}/reports`, icon: FileSpreadsheet, milk: true },
    { label: "Profitability", href: `${MILK_HOME}/profitability`, icon: TrendingUp, milk: true, money: true },
    { label: "Reconciliation", href: `${MILK_HOME}/reconciliation`, icon: Scale, milk: true, money: true },
    { label: "Rules and targets", href: `${MILK_HOME}/settings`, icon: SlidersHorizontal, milk: true },
    { label: "Role preview", href: `${MILK_HOME}/roles`, icon: Eye, milk: true, money: true },
    { label: "Roadmap", href: `${MILK_HOME}/roadmap`, icon: Milestone, milk: true, money: true },
  ],
};

/**
 * The admin's Milk menu (owner, 2026-12-24): one entry. A separate person runs Milk on the Milk desk
 * login; the admin only views the analysis (profit, margins, how the work is running), as with the
 * operations team. The other Milk pages stay reachable from that page's links and by address.
 */
export const MILK_ADMIN: NavSection = {
  title: "Milk",
  items: [{ label: "Milk analysis", href: MILK_ANALYSIS_PATH, icon: PieChart, milk: true, money: true }],
};

export const NAV: NavSection[] = [
  {
    title: "Operations",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Daily board", href: "/board", icon: ClipboardList, permission: "trip.read" },
      { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
      { label: "Live tracking", href: "/tracking", icon: MapPinned, permission: "tracking.read" },
      { label: "Geofences", href: "/geofences", icon: Hexagon, permission: "geofence.read" },
    ],
  },
  {
    title: "Fleet Management",
    items: [
      { label: "Vehicles", href: "/vehicles", icon: Car, permission: "vehicle.read" },
      { label: "Drivers", href: "/drivers", icon: UserSquare2, permission: "driver.read" },
      { label: "Fuel & toll", href: "/fuel", icon: Fuel, permission: ["fuel.read", "fuel.create"] },
    ],
  },
  {
    // Finance screens, advances included: in the Finance portal's menu (finance role), not in the admin sidebar.
    // They keep their addresses, and Ctrl K still finds them for anyone allowed to open them.
    title: "Finance",
    items: [
      { label: "Advances & settlements", href: "/advances", icon: HandCoins, permission: "advance.read", hidden: true },
      { label: "Finance dashboard", href: "/finance-dashboard", icon: PieChart, permission: "finance.read", hidden: true },
      { label: "Expenses & income", href: "/finance", icon: Wallet, permission: "finance.read", hidden: true },
      { label: "Billing & payments", href: "/billing", icon: Receipt, permission: "finance.read", hidden: true },
    ],
  },
  {
    title: "Analytics",
    items: [
      { label: "Reports", href: "/reports", icon: BarChart3, permission: "report.read" },
      { label: "Fleet & financial analytics", href: "/analytics", icon: LineChart, permission: "finance.read" },
    ],
  },
  {
    title: "Data",
    items: [{ label: "Excel imports", href: "/imports", icon: FileUp, permission: "data.import" }],
  },
  MILK_ADMIN,
  {
    title: "Admin",
    items: [
      { label: "Users & access", href: "/organization/users", icon: Users, permission: "user.read" },
      { label: "Audit log", href: "/audit", icon: ScrollText, permission: "audit.read" },
      { label: "Tenants", href: "/platform/tenants", icon: Gauge, platformOnly: true },
    ],
  },
  {
    title: "More",
    secondary: true,
    // Hidden from the menu for now (not needed day to day); the pages still open from search or their address.
    items: [
      { label: "Documents & compliance", href: "/documents", icon: FileText, permission: "document.read", hidden: true },
      { label: "Fuel & FASTag cards", href: "/cards", icon: CreditCard, permission: "fuel.read", hidden: true },
      { label: "Maintenance", href: "/maintenance", icon: Wrench, permission: "maintenance.read", hidden: true },
      { label: "Rate card", href: "/rates", icon: BadgeIndianRupee, permission: "trip.read", hidden: true },
      { label: "Customers", href: "/customers", icon: Building2, permission: "customer.read", hidden: true },
      { label: "Vendors / fleets", href: "/vendors", icon: Handshake, permission: "vendor.read", hidden: true },
      { label: "Suppliers", href: "/suppliers", icon: Store, permission: "supplier.read", hidden: true },
      { label: "GPS devices", href: "/devices", icon: Cpu, permission: "device.read", hidden: true },
      { label: "GPS & integrations", href: "/settings/gps", icon: Satellite, permission: ["tracking.read", "device.read"], hidden: true },
      { label: "Alert rules", href: "/settings/alerts", icon: BellRing, permission: ["alert.manage", "notification.manage"], hidden: true },
      { label: "Branches", href: "/settings/branches", icon: Building, permission: ["tenant.settings.update", "vehicle.read"], hidden: true },
    ],
  },
  {
    title: "Top bar",
    items: [
      { label: "Alerts", href: "/alerts", icon: Bell, permission: "alert.read", hidden: true },
      { label: "Offline data on this device", href: "/sync", icon: CloudCog, hidden: true },
      { label: "Security", href: "/settings/security", icon: ShieldCheck, hidden: true },
      { label: "Appearance", href: "/settings/appearance", icon: Palette, hidden: true },
      { label: "Finance reports & downloads", href: "/finance-reports", icon: Download, permission: ["finance.read", "advance.read"], hidden: true },
    ],
  },
];

/** May this user open the page (permission, platform role)? Hidden items count: they are pages too. */
export function canOpen(item: NavItem, can: (p: Permission | Permission[]) => boolean, isPlatformAdmin: boolean, milk = false, money = false): boolean {
  if (item.milk) return milk && (!item.money || money);
  if (item.platformOnly) return isPlatformAdmin;
  if (!item.permission) return true;
  return (Array.isArray(item.permission) ? item.permission : [item.permission]).some((p) => can(p));
}

/** The role that signs in to the Finance portal (/finance-login): it gets its own short menu. */
export const FINANCE_ROLE = "finance_manager";
export const isFinanceRole = (roleKey: string | null | undefined) => roleKey === FINANCE_ROLE;

/** The Finance portal's menu: only the finance team's screens (each page still checks permissions). */
export const FINANCE_NAV: NavSection[] = [
  {
    title: "Finance",
    items: [
      { label: "Dashboard", href: "/finance-dashboard", icon: PieChart, permission: "finance.read" },
      { label: "Advances & settlements", href: "/advances", icon: HandCoins, permission: "advance.read" },
      { label: "Fuel & toll", href: "/fuel", icon: Fuel, permission: ["fuel.read", "fuel.create"] },
      { label: "Expenses & income", href: "/finance", icon: Wallet, permission: "finance.read" },
      { label: "Billing & payments", href: "/billing", icon: Receipt, permission: "finance.read" },
    ],
  },
  {
    title: "Insights",
    items: [
      { label: "Reports & downloads", href: "/finance-reports", icon: Download, permission: ["finance.read", "advance.read"] },
      { label: "Analytics", href: "/analytics", icon: LineChart, permission: "finance.read" },
      { label: "Audit log", href: "/audit", icon: ScrollText, permission: "audit.read" },
    ],
  },
];

/** A customer's own login: it sees one page, its trips. It has no other menu, search or alerts. */
export const CLIENT_ROLE = "client_viewer";
export const isClientRole = (roleKey: string | null | undefined) => roleKey === CLIENT_ROLE;
export const CLIENT_HOME = "/my-trips";
export const CLIENT_NAV: NavSection[] = [{ title: "My account", items: [{ label: "My trips", href: CLIENT_HOME, icon: Route, permission: "client_trip.read" }] }];

/** A Trip Desk login: the trips of its own clients, as a list and as the sheet. Nothing else. */
export const DESK_ROLE = "trip_desk";
export const isDeskRole = (roleKey: string | null | undefined) => roleKey === DESK_ROLE;
export const DESK_HOME = "/trips";
export const DESK_NAV: NavSection[] = [
  MILK_SECTION,
  MILK_ANALYSIS,
  {
    title: "Trips",
    items: [
      { label: "Trips", href: DESK_HOME, icon: Route, permission: "trip.read" },
      { label: "Sheet", href: "/trips/sheet", icon: Table2, permission: "trip.read" },
      { label: "Excel import", href: "/imports", icon: FileUp, permission: "data.import" },
    ],
  },
];
/** Where a desk login lands: its trips, or the Command Center for a Milk desk (isMilkDesk). */
export const deskHome = (milk = false) => (milk ? MILK_HOME : DESK_HOME);

/** Pages a desk login may open; every other address sends it back to deskHome. `milk`: it may see the Milk section, without its money pages. */
export const deskMayOpen = (pathname: string, milk = false) =>
  pathname === "/imports" ||
  pathname === "/settings/security" ||
  pathname === "/settings/appearance" ||
  (milk && isMilkPath(pathname) && !isMilkMoneyPath(pathname)) ||
  pathname === DESK_HOME ||
  pathname.startsWith(`${DESK_HOME}/`);

/** Is the menu entry for this address current? The desk's "Trips" is not current on its own "Sheet". */
export function pathActive(pathname: string, href: string, roleKey?: string | null): boolean {
  // The Milk overview is the section's front page: it is not current on the pages below it.
  if (href === MILK_HOME) return pathname === href;
  if (isDeskRole(roleKey) && href === DESK_HOME) return pathname === href || (pathname.startsWith(`${href}/`) && !pathname.startsWith("/trips/sheet"));
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** `milk`: this login may see the Milk section (canSeeMilk). */
export function visibleNav(can: (p: Permission | Permission[]) => boolean, isPlatformAdmin: boolean, hasTenant: boolean, roleKey?: string | null, milk = false): NavSection[] {
  return (isClientRole(roleKey) ? CLIENT_NAV : isFinanceRole(roleKey) ? FINANCE_NAV : isDeskRole(roleKey) ? DESK_NAV : NAV).map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.hidden) return false;
      if (item.milk) return milk && (!item.money || roleKey === "tenant_admin");
      if (item.platformOnly) return isPlatformAdmin;
      if (!hasTenant) return false;
      if (!item.permission) return true;
      const perms = Array.isArray(item.permission) ? item.permission : [item.permission];
      return perms.some((p) => can(p));
    }),
  })).filter((s) => s.items.length > 0);
}

/** Shorter titles for the phone top bar, where the full menu label does not fit. */
const SHORT_TITLES: Record<string, string> = {
  "/advances": "Advances",
  "/analytics": "Analytics",
  "/billing": "Billing",
  "/cards": "Cards",
  "/documents": "Documents",
  "/finance": "Expenses",
  "/finance-dashboard": "Finance",
  "/finance-reports": "Reports",
  "/settings/gps": "GPS setup",
  "/sync": "Offline data",
  "/vendors": "Vendors",
};

export function titleFor(pathname: string): string {
  // The longest matching address wins, so /milk/cold-chain is "Cold chain", not "Milk overview".
  let best: NavItem | null = null;
  for (const section of [...NAV, MILK_SECTION, MILK_ANALYSIS]) {
    for (const item of section.items) {
      if ((pathname === item.href || pathname.startsWith(`${item.href}/`)) && item.href.length > (best?.href.length ?? 0)) best = item;
    }
  }
  return best ? (SHORT_TITLES[best.href] ?? best.label) : "SMS Logistics VMS";
}
