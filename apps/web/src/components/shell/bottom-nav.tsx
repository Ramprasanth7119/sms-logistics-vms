"use client";

import { ClipboardList, Fuel, HandCoins, LayoutDashboard, Menu, PieChart, Receipt, Route, Truck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCan, useSession } from "@/lib/auth/session";
import { isMilkDesk } from "@/lib/milk/access";
import { cn } from "@/lib/utils";
import { canOpen, isDeskRole, isFinanceRole, MILK_SECTION, type NavItem, pathActive } from "./nav";

/**
 * Phones: the daily screens one thumb-tap away at the bottom of the screen; "Menu" opens the full
 * navigation drawer. Hidden from tablets up, where the sidebar is visible.
 */
const TABS: NavItem[] = [
  { label: "Home", href: "/dashboard", icon: LayoutDashboard },
  { label: "Board", href: "/board", icon: ClipboardList, permission: "trip.read" },
  { label: "Vehicles", href: "/vehicles", icon: Truck, permission: "vehicle.read" },
  // Advances are the Finance portal's (its own tabs below).
  { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
];

/** Finance portal (finance role): its own four screens. */
const FINANCE_TABS: NavItem[] = [
  { label: "Home", href: "/finance-dashboard", icon: PieChart, permission: "finance.read" },
  { label: "Advances", href: "/advances", icon: HandCoins, permission: "advance.read" },
  { label: "Fuel", href: "/fuel", icon: Fuel, permission: ["fuel.read", "fuel.create"] },
  { label: "Billing", href: "/billing", icon: Receipt, permission: "finance.read" },
];

/** Trip Desk: its two screens. */
const DESK_TABS: NavItem[] = [
  { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
  { label: "Sheet", href: "/trips/sheet", icon: ClipboardList, permission: "trip.read" },
];

/** A Milk desk: Command Center and tracking beside its trips, with short labels; the rest are under Menu. */
const [COMMAND, TRACKING] = MILK_SECTION.items as [NavItem, NavItem];
const MILK_TABS: NavItem[] = [{ ...COMMAND, label: "Command", milk: false }, { ...TRACKING, label: "Tracking", milk: false }, ...DESK_TABS];

export function BottomNav({ onOpenMenu }: { onOpenMenu: () => void }) {
  const pathname = usePathname();
  const can = useCan();
  const roleKey = useSession((s) => s.me?.membership?.roleKey);
  const milkDesk = useSession((s) => isMilkDesk(s.me));
  const finance = isFinanceRole(roleKey);
  const tabs = (finance ? FINANCE_TABS : isDeskRole(roleKey) ? (milkDesk ? MILK_TABS : DESK_TABS) : TABS).filter((t) => canOpen(t, can, false)).slice(0, 4);
  const item = "mx-0.5 flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-medium transition-colors duration-[120ms]";
  return (
    <nav aria-label="Quick" className="no-print fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card px-1.5 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] lg:hidden">
      <ul className="flex h-14">
        {tabs.map((t) => {
          const active = pathActive(pathname, t.href, roleKey);
          return (
            <li key={t.href} className="flex flex-1">
              <Link href={t.href} aria-current={active ? "page" : undefined} className={cn(item, active ? "bg-brand-soft font-semibold text-brand-soft-foreground" : "text-ink-3 hover:text-foreground")}>
                <t.icon className="size-5" aria-hidden />
                <span className="truncate">{t.label}</span>
              </Link>
            </li>
          );
        })}
        <li className="flex flex-1">
          <button type="button" onClick={onOpenMenu} className={cn(item, "text-ink-3 hover:text-foreground")}>
            <Menu className="size-5" aria-hidden />
            Menu
          </button>
        </li>
      </ul>
    </nav>
  );
}
