"use client";

import type { LucideIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * Keyboard for a tablist (put it on the element with role="tablist"): Left and Right arrows move
 * to the previous or next tab (wrapping), Home and End to the first or last, and select it.
 * Disabled tabs (aria-disabled) are skipped.
 */
export function onTabListKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled="true"])')];
  if (!tabs.length) return;
  e.preventDefault();
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (Math.max(at, 0) + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next]!.focus();
  tabs[next]!.click();
}

export interface UnderlineTab<K extends string> {
  key: K;
  label: ReactNode;
  icon?: LucideIcon;
  /** Shown but not selectable (with `title` saying why). */
  disabled?: boolean;
  title?: string;
  /** After the label, e.g. a count. */
  extra?: ReactNode;
}

/**
 * Tabs between sibling views: one tab in the Tab order (the selected one), arrows move between
 * them, and each tab controls the panel `panelId` (render it with <TabPanel>).
 * `variant="pill"`: a page section's views (Advances / Driver month-end; Billing's four books).
 * `variant="underline"` (default): inside a card or dialog, where pills would be too heavy.
 */
export function UnderlineTabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
  panelId,
  scroll,
  className,
  variant = "underline",
}: {
  label: string;
  tabs: readonly UnderlineTab<K>[];
  value: K;
  onChange: (key: K) => void;
  panelId: string;
  /** Scroll sideways on phones when the tabs do not fit; from 640 px they wrap, so none is hidden. */
  scroll?: boolean;
  className?: string;
  variant?: "underline" | "pill";
}) {
  const pill = variant === "pill";
  const list = useRef<HTMLDivElement>(null);
  // On a phone the selected tab may start outside the scrolled row: bring it in, without moving the page.
  useEffect(() => {
    const el = list.current;
    const tab = scroll ? el?.querySelector<HTMLElement>('[aria-selected="true"]') : null;
    if (!el || !tab) return;
    // Sizes are only right once the row is visible and the font has loaded, so follow them.
    const observer = new ResizeObserver(() => {
      const row = el.getBoundingClientRect();
      const box = tab.getBoundingClientRect();
      if (box.right > row.right) el.scrollLeft += box.right - row.right + 12;
      else if (box.left < row.left) el.scrollLeft += box.left - row.left - 12;
    });
    observer.observe(el);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [scroll, value]);
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={onTabListKeyDown}
      className={cn(
        "mb-4",
        pill ? "vms-pilltabs" : "flex gap-1 border-b border-border",
        scroll && "scrollbar-hide max-w-full overflow-x-auto max-sm:-mx-3 max-sm:max-w-none max-sm:px-3 sm:flex-wrap",
        className,
      )}
    >
      {tabs.map((t) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            id={`${panelId}-tab-${t.key}`}
            role="tab"
            type="button"
            aria-selected={selected}
            aria-controls={panelId}
            aria-disabled={t.disabled || undefined}
            tabIndex={selected ? 0 : -1}
            title={t.title}
            onClick={() => !t.disabled && !selected && onChange(t.key)}
            className={pill ? "vms-pilltab" : "vms-linetab"}
          >
            {t.icon && <t.icon className="size-4" aria-hidden />}
            {t.label}
            {t.extra}
          </button>
        );
      })}
    </div>
  );
}

/** Pill tabs: the same component as UnderlineTabs with `variant="pill"`. */
export function PillTabs<K extends string>(props: Omit<Parameters<typeof UnderlineTabs<K>>[0], "variant">) {
  return <UnderlineTabs {...props} variant="pill" />;
}

/** The content of the selected tab of an <UnderlineTabs> with the same `id` as its `panelId`. */
export function TabPanel({ id, value, children }: { id: string; value: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={id} aria-labelledby={`${id}-tab-${value}`}>
      {children}
    </div>
  );
}
