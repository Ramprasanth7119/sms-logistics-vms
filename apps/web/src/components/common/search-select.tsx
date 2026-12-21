"use client";

import { ChevronsUpDown, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SearchOption {
  value: string;
  label: string;
  /** Second line (phone, vehicle, code…); also searched. */
  hint?: string;
  disabled?: boolean;
}

/**
 * Type-to-find picker for long lists (drivers, vehicles, customers): searches label and hint,
 * keyboard friendly, full width on phones. Same height and look as the other form controls.
 */
export function SearchSelect({
  id,
  value,
  onChange,
  options,
  placeholder = "Choose…",
  searchPlaceholder = "Type to search",
  emptyText = "Nothing matches",
  loading,
  clearable,
  invalid,
  className,
  onSearch,
  footnote,
  initialSearch,
  disabled,
  "aria-describedby": describedBy,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  loading?: boolean;
  clearable?: boolean;
  invalid?: boolean;
  className?: string;
  /** Server search: called with what is typed (the options then come from the server). */
  onSearch?: (text: string) => void;
  /** Shown under the list, e.g. that only the first 200 are listed. */
  footnote?: string;
  /** Opens at once with this already typed (the trip sheet: typing on a cell). */
  initialSearch?: string;
  "aria-describedby"?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(!!initialSearch);
  const [text, setText] = useState(initialSearch ?? "");
  const search = (t: string) => {
    setText(t);
    onSearch?.(t);
  };
  // Only once, for the text it opened with.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (initialSearch) onSearch?.(initialSearch);
  }, [initialSearch, onSearch]);
  // The option last picked, kept for its label when a later server search no longer lists it.
  const [picked, setPicked] = useState<SearchOption | null>(null);
  const selected = options.find((o) => o.value === value) ?? (picked?.value === value ? picked : undefined);
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        // The next opening starts from the whole list, like its empty search box.
        if (!o && text) search("");
      }}
    >
      <PopoverTrigger
        render={
          <button
            id={id}
            type="button"
            aria-describedby={describedBy}
            disabled={disabled}
            data-invalid={invalid || undefined}
            className={cn(
              "flex h-11 w-full items-center gap-2 rounded-md border border-input bg-card px-4 text-left text-[0.9375rem] outline-none transition-[border-color] duration-[120ms] hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-ink-4 data-invalid:border-status-critical",
              className,
            )}
          />
        }
      >
        <span className={cn("min-w-0 flex-1 truncate", !selected && "text-subtle")}>
          {loading && !selected ? "Loading…" : selected ? selected.label : placeholder}
          {selected?.hint && <span className="ml-1.5 text-xs text-muted-foreground">{selected.hint}</span>}
        </span>
        {clearable && selected && !disabled ? (
          <span
            role="button"
            tabIndex={-1}
            aria-label="Clear"
            className="grid size-6 place-items-center rounded-full text-ink-3 hover:bg-surface-inset"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
          >
            <X className="size-3.5" aria-hidden />
          </span>
        ) : (
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(92vw,var(--anchor-width,22.5rem))] min-w-72 gap-0 p-0">
        <Command filter={(_id, typed, shown) => ((shown ?? []).join(" ").toLowerCase().includes(typed.toLowerCase().trim()) ? 1 : 0)}>
          <CommandInput placeholder={searchPlaceholder} value={text} onValueChange={search} />
          <CommandList>
            <CommandEmpty>{loading ? "Loading…" : emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem
                  key={o.value}
                  value={o.value}
                  keywords={[o.label, o.hint ?? ""]}
                  disabled={o.disabled}
                  data-checked={o.value === value}
                  onSelect={() => {
                    setPicked(o);
                    onChange(o.value);
                    setOpen(false);
                    if (text) search("");
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{o.label}</span>
                    {o.hint && <span className="block truncate text-xs text-muted-foreground">{o.hint}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
          {footnote && <p className="px-3 pt-1 pb-2.5 text-xs text-ink-3">{footnote}</p>}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
