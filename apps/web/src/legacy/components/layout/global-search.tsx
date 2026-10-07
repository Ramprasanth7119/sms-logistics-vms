"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Search, Truck, Route, Users, X, ArrowRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useRouter } from "next/navigation";
import { mockVehicles, mockTrips, mockDrivers } from "@/legacy/mock-data";
import { cn } from "@/lib/utils";

type ResultGroup = {
  label: string;
  icon: React.ElementType;
  color: string;
  items: { id: string; title: string; subtitle: string; href: string; badge?: string }[];
};

function buildResults(q: string): ResultGroup[] {
  const lq = q.toLowerCase().trim();
  if (!lq) return [];

  const vehicles = mockVehicles
    .filter(
      v =>
        v.regNumber.toLowerCase().includes(lq) ||
        v.make.toLowerCase().includes(lq) ||
        v.model.toLowerCase().includes(lq) ||
        (v.driver ?? "").toLowerCase().includes(lq) ||
        v.branch.toLowerCase().includes(lq)
    )
    .slice(0, 5)
    .map(v => ({
      id: v.id,
      title: v.regNumber,
      subtitle: `${v.make} ${v.model} · ${v.status} · ${v.branch}`,
      href: "/legacy/fleet",
      badge: v.status,
    }));

  const trips = mockTrips
    .filter(t => {
      const origin = typeof t.origin === "string" ? t.origin : (t.origin as any)?.name ?? "";
      const dest = typeof t.destination === "string" ? t.destination : (t.destination as any)?.name ?? "";
      return (
        t.lrNumber.toLowerCase().includes(lq) ||
        t.vehicleReg?.toLowerCase().includes(lq) ||
        t.driverName?.toLowerCase().includes(lq) ||
        origin.toLowerCase().includes(lq) ||
        dest.toLowerCase().includes(lq)
      );
    })
    .slice(0, 5)
    .map(t => {
      const origin = typeof t.origin === "string" ? t.origin : (t.origin as any)?.name ?? "";
      const dest = typeof t.destination === "string" ? t.destination : (t.destination as any)?.name ?? "";
      return {
        id: t.id,
        title: t.lrNumber,
        subtitle: `${origin} → ${dest} · ${t.vehicleReg}`,
        href: "/legacy/trips",
        badge: t.status,
      };
    });

  const drivers = mockDrivers
    .filter(
      d =>
        d.name.toLowerCase().includes(lq) ||
        d.phone.includes(lq) ||
        d.branch.toLowerCase().includes(lq) ||
        d.license.toLowerCase().includes(lq)
    )
    .slice(0, 5)
    .map(d => ({
      id: d.id,
      title: d.name,
      subtitle: `${d.phone} · ${d.branch} · ${d.status}`,
      href: "/legacy/drivers",
      badge: d.status,
    }));

  const groups: ResultGroup[] = [];
  if (vehicles.length) groups.push({ label: "Vehicles", icon: Truck, color: "text-blue-500", items: vehicles });
  if (trips.length) groups.push({ label: "Trips", icon: Route, color: "text-violet-500", items: trips });
  if (drivers.length) groups.push({ label: "Drivers", icon: Users, color: "text-emerald-500", items: drivers });
  return groups;
}

const badgeClass: Record<string, string> = {
  "On Trip": "bg-blue-500/15 text-blue-400 border-blue-500/30",
  "Idle": "bg-amber-500/15 text-amber-400 border-amber-500/30",
  "Maintenance": "bg-red-500/15 text-red-400 border-red-500/30",
  "Available": "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  "In Transit": "bg-blue-500/15 text-blue-400 border-blue-500/30",
  "Delivered": "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  "Delayed": "bg-red-500/15 text-red-400 border-red-500/30",
  "Scheduled": "bg-slate-500/15 text-slate-400 border-slate-500/30",
  "Near Destination": "bg-amber-500/15 text-amber-400 border-amber-500/30",
  "On Leave": "bg-slate-500/15 text-slate-400 border-slate-500/30",
};

export function GlobalSearch() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const results = buildResults(query);
  const hasResults = results.some(g => g.items.length > 0);

  const handleSelect = useCallback((href: string) => {
    router.push(href);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  }, [router]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setQuery("");
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Keyboard shortcut Ctrl+K / Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  return (
    <div ref={containerRef} className="relative">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 app-text-faint pointer-events-none z-10" />
      <Input
        ref={inputRef}
        value={query}
        onChange={e => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => { setFocused(true); setOpen(true); }}
        onBlur={() => setFocused(false)}
        onKeyDown={handleKeyDown}
        placeholder="Search vehicles, trips, drivers..."
        className="pl-9 pr-8 w-72 text-sm app-input border-[var(--app-border)] focus:border-blue-500/50 transition-all"
      />
      {query && (
        <button
          onMouseDown={e => { e.preventDefault(); setQuery(""); }}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 app-text-faint hover:app-text-muted transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}

      {/* Dropdown */}
      {open && (query.length > 0) && (
        <div className="absolute top-[calc(100%+6px)] left-0 w-[420px] app-card shadow-2xl z-50 overflow-hidden max-h-[480px] overflow-y-auto">
          {!hasResults ? (
            <div className="px-4 py-8 text-center">
              <Search className="w-8 h-8 mx-auto mb-2 app-text-faint" />
              <p className="text-sm app-text-muted">No results for &ldquo;{query}&rdquo;</p>
              <p className="text-xs app-text-faint mt-1">Try searching by vehicle number, trip LR, or driver name</p>
            </div>
          ) : (
            <div>
              {results.map(group => (
                <div key={group.label}>
                  {/* Group header */}
                  <div className="flex items-center gap-2 px-4 py-2 border-b app-border">
                    <group.icon className={`w-3.5 h-3.5 ${group.color}`} />
                    <span className="text-[11px] font-semibold uppercase tracking-wider app-text-faint">{group.label}</span>
                    <span className="ml-auto text-[10px] app-text-faint">{group.items.length} result{group.items.length > 1 ? "s" : ""}</span>
                  </div>

                  {/* Items */}
                  {group.items.map(item => (
                    <button
                      key={item.id}
                      onMouseDown={e => { e.preventDefault(); handleSelect(item.href); }}
                      onClick={() => handleSelect(item.href)}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--app-card-hover)] transition-colors group"
                    >
                      <div className="flex-1 min-w-0 pointer-events-none">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium app-text truncate">{item.title}</span>
                          {item.badge && (
                            <span className={cn(
                              "text-[10px] px-1.5 py-0.5 rounded-full border font-medium shrink-0",
                              badgeClass[item.badge] ?? "bg-slate-500/15 text-slate-400 border-slate-500/30"
                            )}>
                              {item.badge}
                            </span>
                          )}
                        </div>
                        <p className="text-xs app-text-faint truncate mt-0.5">{item.subtitle}</p>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 app-text-faint group-hover:app-text-muted shrink-0 opacity-0 group-hover:opacity-100 transition-all pointer-events-none" />
                    </button>
                  ))}
                </div>
              ))}

              {/* Footer */}
              <div className="px-4 py-2 border-t app-border flex items-center justify-between">
                <span className="text-[10px] app-text-faint">
                  {results.reduce((s, g) => s + g.items.length, 0)} result{results.reduce((s, g) => s + g.items.length, 0) !== 1 ? "s" : ""} found
                </span>
                <span className="text-[10px] app-text-faint">Press ESC to close</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
