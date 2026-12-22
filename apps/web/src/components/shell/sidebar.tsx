"use client";

import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown, ChevronsLeft, ChevronsRight, Ellipsis } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { BrandMark } from "@/components/common/brand";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCan, useSession } from "@/lib/auth/session";
import { canSeeMilk, isMilkOnlyDesk } from "@/lib/milk/access";
import { usePersistentState } from "@/lib/persist";
import { cn } from "@/lib/utils";
import { type NavItem, pathActive, visibleNav } from "./nav";

/** The rail of the design system: text links, and a white pill that slides to the page you are on. */
function NavLink({ item, collapsed, onNavigate, rail }: { item: NavItem; collapsed: boolean; onNavigate?: () => void; rail: string }) {
  const pathname = usePathname();
  const reduce = useReducedMotion();
  const roleKey = useSession((s) => s.me?.membership?.roleKey);
  const active = pathActive(pathname, item.href, roleKey);
  const Icon = item.icon;
  const base = cn(
    "vms-nav-item relative isolate flex h-10 items-center gap-3 rounded-md px-3 text-[0.9375rem] font-medium transition-colors duration-[120ms]",
    collapsed && "mx-auto size-12 justify-center px-0",
  );

  const content = (
    <>
      {active && (
        <motion.span
          layoutId={`${rail}-active`}
          aria-hidden
          className="absolute inset-0 -z-10 rounded-md bg-[var(--sidebar-accent)]"
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 38 }}
        />
      )}
      {active && !collapsed && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-[var(--sidebar-primary)]" />}
      <Icon className={cn("shrink-0", collapsed ? "size-5" : "size-[1.125rem]")} strokeWidth={1.7} aria-hidden />
      {!collapsed && <span className="truncate">{item.label}</span>}
      {!collapsed && item.phase && (
        <span className="ml-auto shrink-0 whitespace-nowrap rounded-full bg-surface-sunken px-2 py-0.5 text-xs text-[var(--sb-muted)]">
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
      className={cn(base, "text-[var(--sb-fg)] hover:text-[var(--sb-fg-strong)]")}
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

/** `rail` names this copy of the menu (the desktop sidebar and the phone sheet each slide their own pill). */
export function SidebarNav({ collapsed = false, onNavigate, rail = "sidebar" }: { collapsed?: boolean; onNavigate?: () => void; rail?: string }) {
  const can = useCan();
  const me = useSession((s) => s.me);
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = usePersistentState("sidebar.more", false);
  const sections = visibleNav(can, me?.user.isPlatformAdmin ?? false, !!me?.tenant, me?.membership?.roleKey, canSeeMilk(me), isMilkOnlyDesk(me));
  const isActive = (item: NavItem) => pathActive(pathname, item.href, me?.membership?.roleKey);
  return (
    <nav aria-label="Main" className="grid gap-[1.375rem]">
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
                  "mb-1.5 flex h-8 w-full items-center gap-2 rounded-md px-3 text-xs text-[var(--sb-muted)] hover:text-[var(--sb-fg-strong)]",
                  collapsed && "mx-auto size-12 justify-center px-0",
                )}
              >
                {collapsed ? (
                  <Ellipsis className="size-5" aria-label={open ? "Fewer options" : "More options"} />
                ) : (
                  <>
                    {section.title}
                    <span className="vms-chip-count">{section.items.length}</span>
                    <ChevronDown className={cn("ml-auto size-4 transition-transform duration-[180ms]", open && "rotate-180")} aria-hidden />
                  </>
                )}
              </button>
            ) : (
              !collapsed && <p className="mb-1.5 px-3 text-xs text-[var(--sb-muted)]">{section.title}</p>
            )}
            {open && (
              <ul className="grid gap-0.5">
                {section.items.map((item) => (
                  <li key={item.href}>
                    <NavLink item={item} collapsed={collapsed} onNavigate={onNavigate} rail={rail} />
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
        "vms-sidebar sticky top-0 hidden h-dvh shrink-0 flex-col transition-[width] duration-[180ms] lg:flex",
        collapsed ? "w-[4.75rem]" : "w-[15.5rem]",
      )}
    >
      <div className={cn("flex h-16 items-center border-b border-[var(--sidebar-border)] px-5", collapsed && "justify-center px-0")}>
        <Link href="/dashboard" aria-label="VMS home" className="text-[var(--sb-fg-strong)]">
          {collapsed ? <BrandMark variant="sidebar" hideLabel /> : <BrandMark variant="sidebar" />}
        </Link>
      </div>
      <RailScroll className="flex-1 px-3 pt-2 pb-4">
        <SidebarNav collapsed={collapsed} />
      </RailScroll>
      <div className="p-3">
        {!collapsed && me?.tenant && (
          <div className="mb-2 rounded-lg bg-card px-3 py-2.5">
            <p className="truncate text-sm font-semibold text-[var(--sb-fg-strong)]">{me.tenant.name}</p>
            <p className="truncate text-xs text-[var(--sb-muted)]">
              {me.membership?.roleName}
              {me.membership?.scopeType === "vendor" ? " · vendor access" : ""}
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={onToggle}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-md text-sm text-[var(--sb-muted)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-fg-strong)]"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
        </button>
      </div>
    </aside>
  );
}

/**
 * The menu scrolls without a visible bar: the edge that hides more items fades out instead, so a short
 * window still says "there is more" without a grey track beside the icons.
 */
function RailScroll({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mark = () => {
      el.dataset.above = String(el.scrollTop > 2);
      el.dataset.below = String(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
    };
    mark();
    el.addEventListener("scroll", mark, { passive: true });
    const ro = new ResizeObserver(mark);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", mark);
      ro.disconnect();
    };
  }, []);
  return (
    <div ref={ref} className={cn("vms-rail-scroll", className)}>
      {children}
    </div>
  );
}
