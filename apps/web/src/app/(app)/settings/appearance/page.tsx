"use client";

import { Check, Monitor, Moon, MousePointer2, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { PageHeader, Panel } from "@/components/common/page";
import { type CursorStyle, type Density, type ScreenSize, setAppearance, useAppearance } from "@/lib/appearance";
import { cn } from "@/lib/utils";

function OptionCard({ selected, onSelect, children, label }: { selected: boolean; onSelect: () => void; children: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      onClick={onSelect}
      className={cn(
        "relative grid gap-3 rounded-xl bg-surface-inset p-3 text-left transition-colors duration-[120ms] hover:bg-surface-sunken",
        selected && "bg-brand-soft text-brand-soft-foreground hover:bg-brand-soft",
      )}
    >
      {selected && (
        <span className="absolute top-2.5 right-2.5 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
          <Check className="size-3.5" aria-hidden />
        </span>
      )}
      {children}
    </button>
  );
}

/** A small picture of the app in light or dark: canvas, sidebar with the blue active item, cards. */
function MiniPreview({ dark }: { dark: boolean }) {
  const canvas = dark ? "#050a18" : "#f3f4f6";
  const card = dark ? "#0b1428" : "#ffffff";
  const ink = dark ? "#1b2c52" : "#c9cdd4";
  return (
    <div className="flex h-20 gap-1.5 overflow-hidden rounded-[14px] p-1.5" style={{ background: canvas }} aria-hidden>
      <div className="grid w-1/4 content-start gap-1.5 pt-1">
        <div className="h-2 rounded-full" style={{ background: "#2f7bf6" }} />
        <div className="h-1.5 rounded-full" style={{ background: ink }} />
        <div className="h-1.5 rounded-full" style={{ background: ink }} />
      </div>
      <div className="grid flex-1 grid-cols-2 gap-1.5">
        <div className="rounded-lg" style={{ background: card }} />
        <div className="rounded-lg" style={{ background: card }} />
        <div className="col-span-2 rounded-lg" style={{ background: card }} />
      </div>
    </div>
  );
}

export default function AppearancePage() {
  const { theme, setTheme, resolvedTheme } = useTheme();
  const appearance = useAppearance();
  // next-themes only knows the theme in the browser; render neutral until hydrated.
  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );
  const isDark = mounted && resolvedTheme === "dark";

  return (
    <>
      <PageHeader title="Appearance" description="How VMS looks on this device. Chart colours stay fixed so every series keeps its meaning." />
      <div className="grid max-w-4xl gap-3">
        <Panel title="Theme">
          <div role="radiogroup" aria-label="Theme" className="grid gap-3 sm:grid-cols-3">
            {(
              [
                { key: "light", label: "Light", icon: Sun, dark: false },
                { key: "dark", label: "Dark", icon: Moon, dark: true },
                { key: "system", label: "System", icon: Monitor, dark: isDark },
              ] as const
            ).map(({ key, label, icon: Icon, dark }) => (
              <OptionCard key={key} label={label} selected={mounted && theme === key} onSelect={() => setTheme(key)}>
                <MiniPreview dark={dark} />
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Icon className="size-4" aria-hidden /> {label}
                </span>
              </OptionCard>
            ))}
          </div>
        </Panel>
        <Panel title="Screen size" description="For an office TV or LED screen. Auto keeps laptops at the normal size and grows only on very wide (4K) screens; pick Large or Extra large for a TV or LED wall.">
          <div role="radiogroup" aria-label="Screen size" className="grid gap-3 sm:grid-cols-4">
            {(
              [
                { key: "auto", label: "Auto", text: "Normal; bigger only on 4K", h: "text-base" },
                { key: "normal", label: "Normal", text: "Laptop and desktop", h: "text-sm" },
                { key: "large", label: "Large", text: "Meeting-room TV", h: "text-lg" },
                { key: "xlarge", label: "Extra large", text: "LED wall, read from far", h: "text-2xl" },
              ] as { key: ScreenSize; label: string; text: string; h: string }[]
            ).map((o) => (
              <OptionCard key={o.key} label={o.label} selected={appearance.screen === o.key} onSelect={() => setAppearance({ screen: o.key })}>
                <span className={cn("font-semibold leading-none", o.h)} aria-hidden>Aa</span>
                <span>
                  <span className="block text-sm font-medium">{o.label}</span>
                  <span className="block text-[0.8125rem] opacity-80">{o.text}</span>
                </span>
              </OptionCard>
            ))}
          </div>
        </Panel>
        <Panel title="Mouse pointer" description="A soft ring follows the mouse and wraps the button it is over, so everyone can see what will be clicked.">
          <div role="radiogroup" aria-label="Mouse pointer" className="grid gap-3 sm:grid-cols-2">
            {(
              [
                { key: "halo", label: "Halo", text: "Ring that wraps buttons" },
                { key: "plain", label: "Plain", text: "Normal pointer only" },
              ] as { key: CursorStyle; label: string; text: string }[]
            ).map((o) => (
              <OptionCard key={o.key} label={o.label} selected={appearance.cursor === o.key} onSelect={() => setAppearance({ cursor: o.key })}>
                <span aria-hidden className="grid size-8 place-items-center">
                  {o.key === "halo" ? (
                    <span className="grid h-6 w-8 place-items-center rounded-md border-[1.5px] border-[var(--ring)] bg-[color-mix(in_srgb,var(--ring)_12%,transparent)]">
                      <MousePointer2 className="size-3.5" />
                    </span>
                  ) : (
                    <MousePointer2 className="size-4" />
                  )}
                </span>
                <span>
                  <span className="block text-sm font-medium">{o.label}</span>
                  <span className="block text-[0.8125rem] opacity-80">{o.text}</span>
                </span>
              </OptionCard>
            ))}
          </div>
        </Panel>
        <Panel title="Density">
          <div role="radiogroup" aria-label="Density" className="grid gap-3 sm:grid-cols-2">
            {(
              [
                { key: "comfortable", label: "Comfortable", text: "Roomier spacing" },
                { key: "compact", label: "Compact", text: "More rows on screen" },
              ] as { key: Density; label: string; text: string }[]
            ).map((o) => (
              <OptionCard key={o.key} label={o.label} selected={appearance.density === o.key} onSelect={() => setAppearance({ density: o.key })}>
                <span className="grid gap-1" aria-hidden>
                  {[0, 1, 2].map((i) => (
                    <span key={i} className={cn("rounded-full bg-card", o.key === "compact" ? "h-2" : "h-3.5")} />
                  ))}
                </span>
                <span>
                  <span className="block text-sm font-medium">{o.label}</span>
                  <span className="block text-[0.8125rem] opacity-80">{o.text}</span>
                </span>
              </OptionCard>
            ))}
          </div>
        </Panel>
      </div>
    </>
  );
}
