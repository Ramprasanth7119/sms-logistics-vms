"use client";

import { ClipboardList, HandCoins, LayoutDashboard, Menu, Route, Truck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCan } from "@/lib/auth/session";
import { cn } from "@/lib/utils";
import { canOpen, type NavItem } from "./nav";

/**
 * Phones: the daily screens one thumb-tap away at the bottom of the screen; "Menu" opens the full
 * navigation drawer. Hidden from tablets up, where the sidebar is visible.
 */
const TABS: NavItem[] = [
  { label: "Home", href: "/dashboard", icon: LayoutDashboard },
  { label: "Board", href: "/board", icon: ClipboardList, permission: "trip.read" },
  { label: "Vehicles", href: "/vehicles", icon: Truck, permission: "vehicle.read" },
  { label: "Advances", href: "/advances", icon: HandCoins, permission: "advance.read" },
  // Fills the fourth slot for people without advances (trips are also one tap away on the board).
  { label: "Trips", href: "/trips", icon: Route, permission: "trip.read" },
];

export function BottomNav({ onOpenMenu }: { onOpenMenu: () => void }) {
  const pathname = usePathname();
  const can = useCan();
  const tabs = TABS.filter((t) => canOpen(t, can, false)).slice(0, 4);
  const item = "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.68rem] font-medium";
  return (
    <nav aria-label="Quick" className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
      <ul className="flex h-14">
        {tabs.map((t) => {
          const active = pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <li key={t.href} className="flex flex-1">
              <Link href={t.href} aria-current={active ? "page" : undefined} className={cn(item, active ? "text-primary" : "text-muted-foreground")}>
                <t.icon className="size-5" aria-hidden />
                <span className="truncate">{t.label}</span>
              </Link>
            </li>
          );
        })}
        <li className="flex flex-1">
          <button type="button" onClick={onOpenMenu} className={cn(item, "text-muted-foreground")}>
            <Menu className="size-5" aria-hidden />
            Menu
          </button>
        </li>
      </ul>
    </nav>
  );
}
