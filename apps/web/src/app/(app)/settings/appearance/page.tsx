"use client";

import { Check, Monitor, Moon, Sparkles, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { PageHeader, Panel } from "@/components/common/page";
import { ACCENTS, type Density, EFFECTS, setAppearance, type SidebarStyle, useAppearance } from "@/lib/appearance";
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
        "vms-card vms-interactive relative grid gap-3 p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-primary/30",
        selected && "border-primary ring-1 ring-primary",
      )}
    >
      {selected && (
        <span className="absolute top-2 right-2 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
          <Check className="size-3" aria-hidden />
        </span>
      )}
      {children}
    </button>
  );
}

function MiniPreview({ dark, sidebar }: { dark: boolean; sidebar: "brand" | "light" }) {
  const bg = dark ? "#090e1a" : "#f4f6fa";
  const card = dark ? "#10172a" : "#ffffff";
  const line = dark ? "#1e2a44" : "#e3e8ef";
  return (
    <div className="flex h-20 overflow-hidden rounded-md border border-border" style={{ background: bg }} aria-hidden>
      <div
        className="w-1/4"
        style={{
          background: sidebar === "brand" ? "linear-gradient(180deg, var(--sidebar-bg-2), var(--sidebar-bg))" : card,
          borderRight: sidebar === "light" ? `1px solid ${line}` : undefined,
        }}
      >
        <div className="m-2 h-1.5 rounded-full" style={{ background: "var(--sidebar-active)" }} />
        <div className="mx-2 mt-1.5 h-1 rounded-full opacity-40" style={{ background: sidebar === "brand" ? "#fff" : line }} />
        <div className="mx-2 mt-1.5 h-1 rounded-full opacity-40" style={{ background: sidebar === "brand" ? "#fff" : line }} />
      </div>
      <div className="grid flex-1 grid-cols-2 gap-1.5 p-2">
        <div className="rounded" style={{ background: card, border: `1px solid ${line}` }} />
        <div className="rounded" style={{ background: card, border: `1px solid ${line}` }} />
        <div className="col-span-2 rounded" style={{ background: card, border: `1px solid ${line}` }} />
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
      <PageHeader title="Appearance" description="Personalise how VMS looks on this device. Data colours in charts stay fixed so every series keeps its meaning." />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid gap-4">
          <Panel title="Mode">
            <div role="radiogroup" aria-label="Colour mode" className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  { key: "light", label: "Light", icon: Sun, dark: false },
                  { key: "dark", label: "Dark", icon: Moon, dark: true },
                  { key: "system", label: "System", icon: Monitor, dark: isDark },
                ] as const
              ).map(({ key, label, icon: Icon, dark }) => (
                <OptionCard key={key} label={label} selected={mounted && theme === key} onSelect={() => setTheme(key)}>
                  <MiniPreview dark={dark} sidebar={appearance.sidebar} />
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Icon className="size-4" aria-hidden /> {label}
                  </span>
                </OptionCard>
              ))}
            </div>
          </Panel>

          <Panel title="Accent colour" description="Used for buttons, links, highlights and the sidebar.">
            <div role="radiogroup" aria-label="Accent colour" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {ACCENTS.map((a) => (
                <OptionCard key={a.key} label={a.label} selected={appearance.accent === a.key} onSelect={() => setAppearance({ accent: a.key })}>
                  <span className="flex h-12 overflow-hidden rounded-md" aria-hidden>
                    <span className="w-1/3" style={{ background: a.sidebar }} />
                    <span className="flex-1" style={{ background: a.swatch }} />
                  </span>
                  <span className="text-sm font-medium">{a.label}</span>
                </OptionCard>
              ))}
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Sidebar">
              <div role="radiogroup" aria-label="Sidebar style" className="grid grid-cols-2 gap-3">
                {(
                  [
                    { key: "brand", label: "Brand colour" },
                    { key: "light", label: "Light" },
                  ] as { key: SidebarStyle; label: string }[]
                ).map((o) => (
                  <OptionCard key={o.key} label={o.label} selected={appearance.sidebar === o.key} onSelect={() => setAppearance({ sidebar: o.key })}>
                    <MiniPreview dark={isDark} sidebar={o.key} />
                    <span className="text-sm font-medium">{o.label}</span>
                  </OptionCard>
                ))}
              </div>
            </Panel>
            <Panel title="Density">
              <div role="radiogroup" aria-label="Density" className="grid grid-cols-2 gap-3">
                {(
                  [
                    { key: "comfortable", label: "Comfortable", text: "Roomier spacing" },
                    { key: "compact", label: "Compact", text: "More rows on screen" },
                  ] as { key: Density; label: string; text: string }[]
                ).map((o) => (
                  <OptionCard key={o.key} label={o.label} selected={appearance.density === o.key} onSelect={() => setAppearance({ density: o.key })}>
                    <span className="grid gap-1" aria-hidden>
                      {[0, 1, 2].map((i) => (
                        <span key={i} className={cn("rounded bg-muted", o.key === "compact" ? "h-2" : "h-3.5")} />
                      ))}
                    </span>
                    <span>
                      <span className="block text-sm font-medium">{o.label}</span>
                      <span className="block text-xs text-muted-foreground">{o.text}</span>
                    </span>
                  </OptionCard>
                ))}
              </div>
            </Panel>
          </div>

          <Panel title="Effects" description="Visual polish. Turned off automatically if your device asks for reduced motion.">
            <div role="radiogroup" aria-label="Effects" className="grid gap-3 sm:grid-cols-3">
              {EFFECTS.map((e) => (
                <OptionCard key={e.key} label={e.label} selected={appearance.effects === e.key} onSelect={() => setAppearance({ effects: e.key })}>
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {e.key === "glow" && <Sparkles className="size-4 text-primary" aria-hidden />}
                    {e.label}
                  </span>
                  <span className="text-xs text-muted-foreground">{e.description}</span>
                </OptionCard>
              ))}
            </div>
          </Panel>
        </div>

        <aside className="grid content-start gap-4 xl:sticky xl:top-20">
          <Panel title="Preview">
            <div className="vms-card vms-interactive vms-shine p-4">
              <p className="text-xs text-muted-foreground">Active vehicles</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">—</p>
              <p className="mt-2 text-xs text-muted-foreground">Sample card showing the selected effects</p>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <span className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">Primary</span>
              <span className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-sm">Secondary</span>
              <span className="inline-flex h-8 items-center rounded-lg bg-brand-soft px-3 text-sm font-medium text-primary">Highlight</span>
            </div>
            <p className="mt-5 mb-2 text-xs font-medium text-muted-foreground">Chart data colours (fixed)</p>
            <div className="grid grid-cols-8 gap-1" aria-label="Chart series colours 1 to 8">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <span key={n} className="h-6 rounded" style={{ background: `var(--series-${n})` }} title={`Series ${n}`} />
              ))}
            </div>
            <p className="mt-5 mb-2 text-xs font-medium text-muted-foreground">Status (always with icon and label)</p>
            <ul className="grid gap-1.5 text-sm">
              <li className="flex items-center gap-2 text-status-good">● Good</li>
              <li className="flex items-center gap-2 text-status-warning">▲ Warning</li>
              <li className="flex items-center gap-2 text-status-serious">◆ Serious</li>
              <li className="flex items-center gap-2 text-status-critical">■ Critical</li>
            </ul>
          </Panel>
        </aside>
      </div>
    </>
  );
}
