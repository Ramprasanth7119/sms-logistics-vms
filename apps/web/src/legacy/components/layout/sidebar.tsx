"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard, Truck, MapPin, Users, Route, Fuel, Warehouse,
  BarChart3, Bell, Settings, ChevronLeft, ChevronRight,
  Building2, Brain, CreditCard, Shield,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";

const navItems = [
  { label: "Dashboard",     href: "/legacy/dashboard",     icon: LayoutDashboard, badge: null },
  { label: "Live Tracking", href: "/legacy/tracking",      icon: MapPin,          badge: { text: "LIVE", cls: "bg-red-500/20 text-red-400 border-red-500/30" } },
  { label: "Trip Management",href: "/legacy/trips",         icon: Route,           badge: { text: "54",   cls: "bg-slate-700 text-slate-300 border-slate-600" } },
  { label: "Fleet",         href: "/legacy/fleet",         icon: Truck,           badge: null },
  { label: "Drivers",       href: "/legacy/drivers",       icon: Users,           badge: null },
  { label: "Fuel",          href: "/legacy/fuel",          icon: Fuel,            badge: null },
  { label: "Warehouse",     href: "/legacy/warehouse",     icon: Warehouse,       badge: null },
  { label: "Billing & GST", href: "/legacy/billing",       icon: CreditCard,      badge: null },
  { label: "Reports",       href: "/legacy/reports",       icon: BarChart3,       badge: null },
  { label: "AI Analytics",  href: "/legacy/analytics",     icon: Brain,           badge: { text: "NEW",  cls: "bg-blue-500/20 text-blue-400 border-blue-500/30" } },
  { label: "Alerts",        href: "/legacy/alerts",        icon: Bell,            badge: { text: "6",    cls: "bg-red-500 text-white border-0" } },
  { label: "Organization",  href: "/legacy/organization",  icon: Building2,       badge: null },
  { label: "Settings",      href: "/legacy/settings",      icon: Settings,        badge: null },
];

export function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();

  return (
    <motion.aside
      initial={false}
      animate={{ width: collapsed ? 68 : 252 }}
      transition={{ duration: 0.2, ease: "easeInOut" }}
      className="relative flex flex-col h-screen shrink-0 overflow-hidden"
      style={{ backgroundColor: "var(--app-sidebar-bg)", borderRight: "1px solid var(--app-border)" }}
    >
      {/* Logo */}
      <div className="flex items-center gap-3 px-4 py-[18px]" style={{ borderBottom: "1px solid rgba(100,116,139,0.2)" }}>
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-500 flex items-center justify-center shrink-0 shadow-lg shadow-blue-500/20">
          <Truck className="w-5 h-5 text-white" />
        </div>
        <AnimatePresence>
          {!collapsed && (
            <motion.div
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.15 }}
            >
              <p className="font-bold text-white text-sm leading-tight tracking-wide">SMS LOGISTICS VMS</p>
              <p className="text-[11px] text-slate-400">Logistics ERP</p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-0.5 scrollbar-hide">
        {navItems.map((item) => {
          const isActive = pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              title={collapsed ? item.label : undefined}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-150 group select-none",
                isActive
                  ? "bg-blue-600/20 text-blue-400 ring-1 ring-blue-500/30"
                  : "text-slate-400 hover:bg-white/5 hover:text-slate-100"
              )}
            >
              <Icon className={cn("w-[18px] h-[18px] shrink-0", isActive ? "text-blue-400" : "text-slate-500 group-hover:text-slate-300")} />
              <AnimatePresence>
                {!collapsed && (
                  <motion.span
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="text-sm font-medium flex-1 whitespace-nowrap truncate"
                  >
                    {item.label}
                  </motion.span>
                )}
              </AnimatePresence>
              {!collapsed && item.badge && (
                <span className={cn("text-[10px] font-bold px-1.5 py-0.5 rounded-full border", item.badge.cls)}>
                  {item.badge.text}
                </span>
              )}
              {collapsed && item.badge && (
                <span className="absolute right-1 top-1 w-1.5 h-1.5 rounded-full bg-red-500" />
              )}
            </Link>
          );
        })}
      </nav>

      {/* User */}
      <div className="p-3" style={{ borderTop: "1px solid rgba(100,116,139,0.2)" }}>
        <div className={cn("flex items-center gap-3 px-2 py-2 rounded-xl", !collapsed && "bg-white/5")}>
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-violet-500 to-purple-600 flex items-center justify-center shrink-0 shadow">
            <Shield className="w-4 h-4 text-white" />
          </div>
          <AnimatePresence>
            {!collapsed && (
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="min-w-0">
                <p className="text-xs font-semibold text-slate-200 truncate">Super Admin</p>
                <p className="text-[11px] text-slate-500 truncate">admin@smslogistics.in</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Collapse toggle */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="absolute -right-3 top-14 w-6 h-6 bg-slate-700 border border-slate-600 rounded-full flex items-center justify-center hover:bg-slate-600 transition-colors z-20 shadow-md"
      >
        {collapsed
          ? <ChevronRight className="w-3 h-3 text-slate-300" />
          : <ChevronLeft  className="w-3 h-3 text-slate-300" />}
      </button>
    </motion.aside>
  );
}
