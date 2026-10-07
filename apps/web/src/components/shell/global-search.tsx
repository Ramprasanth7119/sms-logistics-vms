"use client";

import { useQuery } from "@tanstack/react-query";
import { Building2, Handshake, Loader2, Search, Truck, UserSquare2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Result {
  type: "vehicle" | "driver" | "vendor" | "customer";
  id: string;
  title: string;
  subtitle: string | null;
}

const META = {
  vehicle: { icon: Truck, label: "Vehicles", href: (id: string) => `/vehicles/view?id=${id}` },
  driver: { icon: UserSquare2, label: "Drivers", href: (id: string) => `/drivers?id=${id}` },
  vendor: { icon: Handshake, label: "Vendors", href: (id: string) => `/vendors/view?id=${id}` },
  customer: { icon: Building2, label: "Customers", href: () => `/customers` },
} as const;

/** Top-bar search (⌘K / Ctrl+K) across vehicles, drivers, vendors and customers the user can see. */
export function GlobalSearch() {
  const router = useRouter();
  const tenant = useTenantKey();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useQuery({
    queryKey: [tenant, "search", debounced],
    queryFn: () => api<Result[]>("/search", { query: { q: debounced } }),
    enabled: debounced.length >= 2,
    staleTime: 30_000,
  });
  const items = results.data ?? [];
  const go = (r: Result) => {
    setOpen(false);
    setQ("");
    router.push(META[r.type].href(r.id));
  };

  return (
    <div className="relative hidden w-full max-w-md md:block">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open && debounced.length >= 2}
        aria-controls="global-search-results"
        aria-label="Search vehicles, drivers, vendors and customers"
        placeholder="Search vehicles, drivers, vendors…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, items.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && items[active]) {
            go(items[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        className="h-10 w-full rounded-xl border border-border bg-card pr-14 pl-9 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15"
      />
      <kbd className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded border border-border bg-muted px-1.5 text-[0.65rem] text-muted-foreground">Ctrl K</kbd>
      {open && debounced.length >= 2 && (
        <div id="global-search-results" role="listbox" className="absolute top-12 z-50 w-full overflow-hidden rounded-xl border border-border bg-popover shadow-[var(--shadow-pop)]">
          {results.isLoading ? (
            <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Searching…
            </p>
          ) : items.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">No matches for “{debounced}”.</p>
          ) : (
            <ul className="max-h-96 overflow-y-auto py-1">
              {items.map((r, i) => {
                const M = META[r.type];
                const showHeader = i === 0 || items[i - 1]!.type !== r.type;
                return (
                  <li key={`${r.type}-${r.id}`}>
                    {showHeader && <p className="px-4 pt-2 pb-1 text-[0.68rem] font-semibold uppercase tracking-wide text-muted-foreground">{M.label}</p>}
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === active}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => go(r)}
                      onMouseEnter={() => setActive(i)}
                      className={cn("flex w-full items-center gap-3 px-4 py-2 text-left text-sm", i === active && "bg-muted")}
                    >
                      <M.icon className="size-4 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{r.type === "vehicle" ? formatRegistration(r.title) : r.title}</span>
                        {r.subtitle && <span className="block truncate text-xs text-muted-foreground">{r.subtitle}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
