"use client";

import { ChevronDown, ChevronsLeft, ChevronsRight, Ellipsis } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark } from "@/components/common/brand";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCan, useSession } from "@/lib/auth/session";
import { usePersistentState } from "@/lib/persist";
import { cn } from "@/lib/utils";
import { type NavItem, visibleNav } from "./nav";

function NavLink({ item, collapsed, onNavigate }: { item: NavItem; collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  const Icon = item.icon;
  const base = cn(
    "vms-nav-item group flex h-9 items-center gap-3 rounded-lg px-2.5 text-[0.84rem] font-medium transition-colors",
    collapsed && "justify-center px-0",
  );

  const content = (
    <>
      <Icon className="size-[18px] shrink-0" aria-hidden />
      {!collapsed && <span className="truncate">{item.label}</span>}
      {!collapsed && item.phase && (
        <span className="ml-auto shrink-0 whitespace-nowrap rounded-md border border-[var(--sb-border)] px-1.5 py-px text-[0.66rem] font-medium text-[var(--sb-muted)]">
          Phase {item.phase}
        </span>
      )}
    </>
  );

  const element = item.phase ? (
    <span aria-disabled className={cn(base, "cursor-not-allowed text-[var(--sb-muted)] opacity-80")}>
      {content}
    </span>
  ) : (
    <Link
      href={item.href}
      onClick={onNavigate}
      data-active={active}
      aria-current={active ? "page" : undefined}
      className={cn(base, "text-[var(--sb-fg)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-fg-strong)]")}
    >
      {content}
    </Link>
  );

  if (!collapsed && !item.phase) return element;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="block" />}>{element}</TooltipTrigger>
      <TooltipContent side="right">{item.phase ? `${item.label} — arrives in Phase ${item.phase}` : item.label}</TooltipContent>
    </Tooltip>
  );
}

export function SidebarNav({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const can = useCan();
  const me = useSession((s) => s.me);
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = usePersistentState("sidebar.more", false);
  const sections = visibleNav(can, me?.user.isPlatformAdmin ?? false, !!me?.tenant, me?.membership?.roleKey);
  const isActive = (item: NavItem) => pathname === item.href || pathname.startsWith(`${item.href}/`);
  return (
    <nav aria-label="Main" className="grid gap-5">
      {sections.map((section) => {
        // "More": folded until opened, and always open while one of its pages is showing.
        const open = !section.secondary || moreOpen || section.items.some(isActive);
        return (
          <div key={section.title}>
            {section.secondary ? (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setMoreOpen(!moreOpen)}
                title={collapsed ? (open ? "Fewer options" : "More options") : undefined}
                className={cn(
                  "mb-1.5 flex w-full items-center gap-2 rounded-md px-2.5 py-1 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-[var(--sb-muted)] hover:text-[var(--sb-fg-strong)]",
                  collapsed && "justify-center px-0",
                )}
              >
                {collapsed ? (
                  <Ellipsis className="size-[18px]" aria-label={open ? "Fewer options" : "More options"} />
                ) : (
                  <>
                    {section.title}
                    <span className="normal-case tracking-normal font-normal">({section.items.length})</span>
                    <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
                  </>
                )}
              </button>
            ) : (
              !collapsed && <p className="mb-1.5 px-2.5 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-[var(--sb-muted)]">{section.title}</p>
            )}
            {open && (
              <ul className="grid gap-0.5">
                {section.items.map((item) => (
                  <li key={item.href}>
                    <NavLink item={item} collapsed={collapsed} onNavigate={onNavigate} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const me = useSession((s) => s.me);
  return (
    <aside
      className={cn(
        "vms-sidebar sticky top-0 hidden h-dvh shrink-0 flex-col transition-[width] duration-200 lg:flex",
        collapsed ? "w-[72px]" : "w-[252px]",
      )}
    >
      <div className={cn("flex h-16 items-center px-4", collapsed && "justify-center px-0")}>
        <Link href="/dashboard" aria-label="VMS home" className="text-[var(--sb-fg-strong)]">
          {collapsed ? <BrandMark variant="sidebar" hideLabel /> : <BrandMark variant="sidebar" />}
        </Link>
      </div>
      <div className="flex-1 overflow-y-auto px-3 pb-4 [scrollbar-width:thin]">
        <SidebarNav collapsed={collapsed} />
      </div>
      <div className="border-t border-[var(--sb-border)] p-3">
        {!collapsed && me?.tenant && (
          <div className="mb-2 rounded-lg bg-[var(--sb-hover)] px-3 py-2.5">
            <p className="truncate text-[0.8rem] font-semibold text-[var(--sb-fg-strong)]">{me.tenant.name}</p>
            <p className="truncate text-[0.72rem] text-[var(--sb-muted)]">
              {me.membership?.roleName}
              {me.membership?.scopeType === "vendor" ? " · vendor access" : ""}
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={onToggle}
          className="flex h-8 w-full items-center justify-center gap-2 rounded-lg text-[0.78rem] text-[var(--sb-muted)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-fg-strong)]"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
        </button>
      </div>
    </aside>
  );
}
