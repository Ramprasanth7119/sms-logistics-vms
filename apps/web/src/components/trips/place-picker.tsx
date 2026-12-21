"use client";

import type { TripPlace } from "@vms/contracts";
import { closeSpelling, placeKey, placeMatch } from "@vms/domain";
import { Check, ChevronDown, MapPin, Plus } from "lucide-react";
import { forwardRef, useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Type-to-find place box for the trip form. Lists the names already in use (as the sheets write
 * them) and finds them by name, MRF plant code or another spelling ("akm" → AKM, ARAKKONAM).
 * Typing a name that exists in another case snaps to it; a close spelling asks "use X?" so the
 * same place is not entered twice. A new place can still be used on purpose.
 */

export interface PlaceValue {
  name: string;
  /** Customer site or geofence picked from the list. */
  ref: string | null;
}

const SOURCE_LABEL: Record<TripPlace["source"], string> = { trips: "", rate: "Rate card", site: "Customer site", geofence: "Geofence" };

export function placeHint(p: TripPlace, kind: "pickup" | "drop"): string {
  const parts = [
    p.code && placeKey(p.code) !== placeKey(p.name) ? `Plant ${p.code}` : p.code ? "Plant code" : null,
    p.aliases.length ? `also ${p.aliases.join(", ")}` : null,
    SOURCE_LABEL[p.source] || null,
    (kind === "pickup" ? p.pickups : p.drops) ? `${kind === "pickup" ? p.pickups : p.drops}× as ${kind === "pickup" ? "source" : "destination"}` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

export const PlacePicker = forwardRef<
  HTMLInputElement,
  {
    id?: string;
    kind: "pickup" | "drop";
    value: PlaceValue;
    onChange: (v: PlaceValue) => void;
    places: TripPlace[] | undefined;
    loading?: boolean;
    /** The place list could not be loaded (typing a name still works). */
    failed?: boolean;
    invalid?: boolean;
    describedBy?: string;
    placeholder?: string;
  }
>(function PlacePicker({ id, kind, value, onChange, places, loading, failed, invalid, describedBy, placeholder }, ref) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // the name last picked from the list: reopening then lists every place; typing filters again
  const [picked, setPicked] = useState<string | null>(null);
  const showAll = !!value.ref || (picked !== null && picked === value.name);
  const all = useMemo(() => places ?? [], [places]);
  const exact = all.find((p) => !p.ref && placeKey(p.name) === placeKey(value.name)) ?? all.find((p) => placeKey(p.name) === placeKey(value.name));
  const matches = useMemo(() => {
    const used = (p: TripPlace) => (kind === "pickup" ? p.pickups * 2 + p.drops : p.drops * 2 + p.pickups);
    return all
      // a chosen place (or nothing typed) lists everything, so another can be picked
      .map((p) => ({ p, score: placeMatch(p, showAll ? "" : value.name) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || used(b.p) - used(a.p) || a.p.name.localeCompare(b.p.name))
      .slice(0, showAll || !value.name.trim() ? 200 : 12)
      .map((x) => x.p);
  }, [all, kind, showAll, value.name]);
  const typed = value.name.trim();
  const similar = typed && !exact ? all.filter((p) => closeSpelling(p.name, typed)).slice(0, 2) : [];
  // the rows of the open list: matches, then "use as a new place" when nothing has this name
  const rows: ({ kind: "place"; p: TripPlace } | { kind: "new" })[] = [...matches.map((p) => ({ kind: "place" as const, p })), ...(typed.length >= 2 && !exact ? [{ kind: "new" as const }] : [])];
  const choose = (p: TripPlace) => {
    onChange({ name: p.name, ref: p.ref });
    setPicked(p.name);
    setOpen(false);
  };
  const pick = (i: number) => {
    const row = rows[i];
    if (!row) return;
    if (row.kind === "place") choose(row.p);
    else setOpen(false);
  };
  const selected = exact && placeKey(exact.name) === placeKey(value.name) ? exact : null;

  return (
    <div className="grid gap-1">
      <div className="relative">
        <MapPin className={cn("pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2", kind === "pickup" ? "text-status-good" : "text-status-critical")} aria-hidden />
        <input
          ref={ref}
          id={id}
          role="combobox"
          aria-expanded={open && rows.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && rows[active] ? `${listId}-${active}` : undefined}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          spellCheck={false}
          value={value.name}
          placeholder={loading ? "Loading places…" : placeholder}
          onChange={(e) => {
            onChange({ name: e.target.value.toUpperCase().replace(/^\s+/, ""), ref: null });
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          // clicking the box again (already focused) reopens the list
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            // same name in another case or spacing: use the name as it is already written
            if (exact && exact.name !== value.name && placeKey(exact.name) === placeKey(value.name)) onChange({ name: exact.name, ref: exact.ref });
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(a + 1, rows.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && open && rows.length > 0) {
              e.preventDefault();
              pick(active);
            } else if (e.key === "Tab" && open && typed && rows[active]?.kind === "place" && placeMatch(matches[active]!, typed) >= 3) {
              // Tab takes the highlighted place when the typing clearly points at it ("tv" → TVT)
              pick(active);
            } else if (e.key === "Escape" && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          className={cn(
            "h-11 w-full rounded-md border border-input bg-card pr-11 pl-10 text-[0.9375rem] font-medium text-foreground outline-none transition-[border-color] duration-[120ms] placeholder:font-normal placeholder:text-subtle hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-status-critical",
          )}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? "Hide places" : "Show all places"}
          className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-ink-3 hover:bg-surface-inset"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (open) return setOpen(false);
            e.currentTarget.parentElement?.querySelector("input")?.focus();
            setActive(0);
            setOpen(true);
          }}
        >
          <ChevronDown className={cn("size-4 transition-transform duration-200 ease-[var(--ease-out)]", open && "rotate-180")} aria-hidden />
        </button>
        {open && rows.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            className="absolute inset-x-0 top-full z-50 mt-1.5 max-h-64 overflow-y-auto rounded-xl bg-popover p-1.5 text-sm text-popover-foreground shadow-[var(--shadow-pop)] ring-1 ring-[var(--edge)]"
            // keep focus in the input while choosing with the mouse
            onMouseDown={(e) => e.preventDefault()}
          >
            {rows.map((row, i) => (
              <li
                key={row.kind === "place" ? `${row.p.name}${row.p.ref ?? ""}` : "new"}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
                className={cn("flex min-h-10 cursor-pointer items-start gap-2 rounded-md px-3 py-2", i === active && "bg-surface-inset")}
              >
                {row.kind === "place" ? (
                  <>
                    <Check className={cn("mt-0.5 size-4 shrink-0", selected === row.p ? "text-foreground" : "invisible")} aria-hidden />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{row.p.name}</span>
                        {row.p.code && placeKey(row.p.code) !== placeKey(row.p.name) && (
                          <span className="num rounded-full bg-surface-warm px-2 text-xs font-semibold text-ink-2">{row.p.code}</span>
                        )}
                      </span>
                      {placeHint(row.p, kind) && <span className="block truncate text-[0.8125rem] text-ink-3">{placeHint(row.p, kind)}</span>}
                    </span>
                  </>
                ) : (
                  <>
                    <Plus className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
                    <span className="min-w-0">
                      Use <span className="font-medium">“{typed}”</span> as a new place
                      {similar.length > 0 && <span className="block text-xs text-status-warning">Check first: {similar.map((p) => p.name).join(", ")} already exist</span>}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {failed && !typed && <p className="text-xs text-status-warning">Could not load the place list. Type the name, or reopen the form.</p>}
      {!open && typed && (selected ? (
        placeHint(selected, kind) && <p className="text-xs text-muted-foreground">{placeHint(selected, kind)}</p>
      ) : similar.length > 0 ? (
        <p className="text-xs text-status-warning">
          New place. Did you mean{" "}
          {similar.map((p, i) => (
            <span key={p.name}>
              {i > 0 && " or "}
              <button type="button" className="font-semibold underline underline-offset-2" onClick={() => choose(p)}>
                {p.name}
              </button>
            </span>
          ))}
          ?
        </p>
      ) : (
        all.length > 0 && <p className="text-xs text-muted-foreground">New place — not used on any trip yet.</p>
      ))}
    </div>
  );
});
