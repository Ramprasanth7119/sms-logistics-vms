"use client";

import { useQuery } from "@tanstack/react-query";
import { Building2, Handshake, LayoutGrid, Loader2, Route, Search, Truck, UserSquare2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/client";
import { useTenantKey } from "@/lib/api/queries";
import { useCan, useSession } from "@/lib/auth/session";
import { formatRegistration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { canSeeMilk, canSeeMilkMoney } from "@/lib/milk/access";
import { DESK_NAV, FINANCE_NAV, NAV, canOpen, isDeskRole, isFinanceRole } from "./nav";

interface Result {
  type: "page" | "vehicle" | "driver" | "trip" | "vendor" | "customer";
  id: string;
  title: string;
  subtitle: string | null;
}

const META = {
  page: { icon: LayoutGrid, label: "Pages", href: (href: string) => href },
  vehicle: { icon: Truck, label: "Vehicles", href: (id: string) => `/vehicles/view?id=${id}` },
  driver: { icon: UserSquare2, label: "Drivers", href: (id: string) => `/drivers?id=${id}` },
  trip: { icon: Route, label: "Trips", href: (id: string) => `/trips/view?id=${id}` },
  vendor: { icon: Handshake, label: "Vendors", href: (id: string) => `/vendors/view?id=${id}` },
  customer: { icon: Building2, label: "Customers", href: () => `/customers` },
} as const;

/** Top-bar search (⌘K / Ctrl+K): pages, and the vehicles, drivers, trips (code / LR), vendors and customers the user can see. */
export function GlobalSearch() {
  const router = useRouter();
  const tenant = useTenantKey();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  /** Phones: the search opens as a full-width bar over the top bar. */
  const [phoneOpen, setPhoneOpen] = useState(false);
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
    queryFn: ({ signal }) => api<Result[]>("/search", { query: { q: debounced }, signal }),
    enabled: debounced.length >= 2,
    staleTime: 30_000,
  });
  const can = useCan();
  const isPlatformAdmin = useSession((s) => s.me?.user.isPlatformAdmin ?? false);
  const me = useSession((s) => s.me);
  const milk = canSeeMilk(me);
  // the finance role and the desks search their own pages only, like their menus
  const roleKey = useSession((s) => s.me?.membership?.roleKey);
  const menu = isFinanceRole(roleKey) ? FINANCE_NAV : isDeskRole(roleKey) ? DESK_NAV : NAV;
  // Pages match locally, so screens folded under "More" are one search away.
  const needle = debounced.toLowerCase();
  const pages: Result[] =
    debounced.length >= 2
      ? menu.flatMap((s) => s.items)
          .filter((i) => canOpen(i, can, isPlatformAdmin, milk, canSeeMilkMoney(me)) && i.label.toLowerCase().includes(needle))
          .slice(0, 4)
          .map((i) => ({ type: "page" as const, id: i.href, title: i.label, subtitle: null }))
      : [];
  const items = [...pages, ...(results.data ?? [])];
  const go = (r: Result) => {
    setOpen(false);
    setPhoneOpen(false);
    setQ("");
    router.push(META[r.type].href(r.id));
  };

  return (
    <>
    <button
      type="button"
      className="grid size-10 place-items-center rounded-full bg-surface-warm text-foreground hover:bg-card lg:hidden"
      aria-label="Search"
      onClick={() => {
        setPhoneOpen(true);
        setOpen(true);
        setTimeout(() => inputRef.current?.focus(), 0);
      }}
    >
      <Search className="size-5" aria-hidden />
    </button>
    <div className={cn("w-full max-w-md", phoneOpen ? "fixed inset-x-0 top-0 z-50 max-w-none border-b border-border bg-background p-3" : "relative hidden lg:block")}>
      <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-ink-3" aria-hidden />
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open && debounced.length >= 2}
        aria-controls="global-search-results"
        aria-label="Search pages, vehicles, drivers, trips, vendors and customers"
        placeholder="Search vehicles, trips, drivers"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() =>
          setTimeout(() => {
            setOpen(false);
            setPhoneOpen(false);
          }, 150)
        }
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
            setPhoneOpen(false);
            inputRef.current?.blur();
          }
        }}
        className="h-10 w-full rounded-md border border-border bg-surface-inset pr-16 pl-11 text-[0.9375rem] outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      />
      {phoneOpen ? (
        <button type="button" aria-label="Close search" className="absolute top-1/2 right-2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-surface-inset" onMouseDown={(e) => e.preventDefault()} onClick={() => setPhoneOpen(false)}>
          <X className="size-4" aria-hidden />
        </button>
      ) : (
        <span aria-hidden className="pointer-events-none absolute top-1/2 right-5 -translate-y-1/2 text-xs text-ink-3">Ctrl K</span>
      )}
      </div>
      {open && debounced.length >= 2 && (
        <div id="global-search-results" role="listbox" className={cn("z-40 w-full overflow-hidden rounded-xl bg-popover p-2 shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)]", phoneOpen ? "mt-2" : "absolute top-14")}>
          {results.isLoading && !items.length ? (
            <p className="flex items-center gap-2 px-3 py-3 text-sm text-ink-3">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Searching…
            </p>
          ) : items.length === 0 ? (
            <p className="px-3 py-3 text-sm text-ink-3">No vehicle, trip or driver matches “{debounced}”.</p>
          ) : (
            <ul className="max-h-96 overflow-y-auto">
              {items.map((r, i) => {
                const M = META[r.type];
                const showHeader = i === 0 || items[i - 1]!.type !== r.type;
                return (
                  <li key={`${r.type}-${r.id}`}>
                    {showHeader && <p className="px-3 pt-2 pb-1 text-xs text-ink-3">{M.label}</p>}
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === active}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => go(r)}
                      onMouseEnter={() => setActive(i)}
                      className={cn("flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 py-1.5 text-left text-sm", i === active && "bg-surface-inset")}
                    >
                      <M.icon className="size-4 text-ink-3" aria-hidden />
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
    </>
  );
}
