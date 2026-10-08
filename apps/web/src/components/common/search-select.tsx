"use client";

import { ChevronsUpDown, X } from "lucide-react";
import { useState } from "react";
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
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            id={id}
            type="button"
            data-invalid={invalid || undefined}
            className={cn(
              "flex h-10 w-full items-center gap-2 rounded-lg border border-input bg-card px-3 text-left text-sm shadow-xs outline-none transition-[border-color,box-shadow] focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-primary/20 data-invalid:border-destructive",
              className,
            )}
          />
        }
      >
        <span className={cn("min-w-0 flex-1 truncate", !selected && "text-subtle")}>
          {loading && !selected ? "Loading…" : selected ? selected.label : placeholder}
          {selected?.hint && <span className="ml-1.5 text-xs text-muted-foreground">{selected.hint}</span>}
        </span>
        {clearable && selected ? (
          <span
            role="button"
            tabIndex={-1}
            aria-label="Clear"
            className="rounded p-0.5 text-muted-foreground hover:bg-muted"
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
      <PopoverContent align="start" className="w-[min(92vw,var(--anchor-width,360px))] min-w-72 gap-0 p-0">
        <Command filter={(itemValue, search) => (itemValue.toLowerCase().includes(search.toLowerCase().trim()) ? 1 : 0)}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{loading ? "Loading…" : emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem
                  key={o.value}
                  value={`${o.label} ${o.hint ?? ""} ${o.value}`}
                  disabled={o.disabled}
                  data-checked={o.value === value}
                  onSelect={() => {
                    onChange(o.value);
                    setOpen(false);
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
        </Command>
      </PopoverContent>
    </Popover>
  );
}
