import type { RoleItem, UserListItem } from "@vms/contracts";
import { FEATURES, featuresOfRole, type FeatureKey } from "@vms/permissions";
import { ChartColumn, FileSpreadsheet, FileText, Fuel, IdCard, IndianRupee, ListChecks, MapPin, Route, Settings, Truck, Wallet, type LucideIcon } from "lucide-react";

const GROUPS = ["Daily work", "Fleet", "Money", "Admin"] as const;

/** Where each feature sits in the list, and its icon. Keys are listed in the order shown. */
const LOOK: Record<FeatureKey, { group: (typeof GROUPS)[number]; icon: LucideIcon }> = {
  trips: { group: "Daily work", icon: Route },
  trip_steps: { group: "Daily work", icon: ListChecks },
  files: { group: "Daily work", icon: FileText },
  import: { group: "Daily work", icon: FileSpreadsheet },
  reports: { group: "Daily work", icon: ChartColumn },
  vehicles: { group: "Fleet", icon: Truck },
  drivers: { group: "Fleet", icon: IdCard },
  tracking: { group: "Fleet", icon: MapPin },
  fuel: { group: "Fleet", icon: Fuel },
  advances: { group: "Money", icon: Wallet },
  finance: { group: "Money", icon: IndianRupee },
  admin: { group: "Admin", icon: Settings },
};
const ORDER = Object.keys(LOOK) as FeatureKey[];

const LINK = "rounded-md px-2 py-1 text-xs font-medium text-brand-text hover:bg-brand-soft disabled:pointer-events-none disabled:opacity-50";

/** Tick boxes for what one login can use. null means everything its role allows; ticks only take away. */
export function FeatureTicks({ role, value, onChange, error }: { role: RoleItem; value: FeatureKey[] | null; onChange: (v: FeatureKey[] | null) => void; error?: string }) {
  if (role.key === "tenant_admin") return <p className="text-xs text-ink-3">Admin logins always have every feature.</p>;
  const offered = featuresOfRole(role.permissions);
  if (offered.length === 0) return null;
  const ticked = offered.filter((k) => !value || value.includes(k));
  const toggle = (key: FeatureKey) => {
    const next = offered.filter((k) => (k === key ? !ticked.includes(k) : ticked.includes(k)));
    // Everything ticked stays null, so the login keeps its whole role.
    onChange(next.length === offered.length ? null : next);
  };
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-1 text-sm font-medium">Features</legend>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p aria-live="polite" className="text-xs font-medium text-ink-2">
          {ticked.length} of {offered.length} features on
        </p>
        <div className="flex gap-1">
          <button type="button" className={LINK} onClick={() => onChange(null)} disabled={ticked.length === offered.length}>
            Select all
          </button>
          <button type="button" className={LINK} onClick={() => onChange([])} disabled={ticked.length === 0}>
            Clear
          </button>
        </div>
      </div>
      {GROUPS.map((group) => {
        const keys = ORDER.filter((k) => LOOK[k].group === group && offered.includes(k));
        if (keys.length === 0) return null;
        return (
          <div key={group} role="group" aria-label={group} className="grid min-w-0 gap-1.5">
            <h3 className="text-xs font-semibold text-ink-3">{group}</h3>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {FEATURES.filter((f) => keys.includes(f.key))
                .sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key))
                .map((f) => {
                  const Icon = LOOK[f.key].icon;
                  return (
                    <label
                      key={f.key}
                      className="group flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-sm hover:bg-surface-sunken has-checked:border-brand has-checked:bg-brand-soft has-checked:hover:bg-brand-soft has-focus-visible:ring-2 has-focus-visible:ring-ring"
                    >
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3 group-has-checked:text-brand-text" />
                      <span className="min-w-0 flex-1 break-words">
                        <span className="block font-medium">{f.label}</span>
                        <span className="block text-xs text-ink-3">{f.hint}</span>
                      </span>
                      <input type="checkbox" name="feature" value={f.key} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary outline-none" checked={ticked.includes(f.key)} onChange={() => toggle(f.key)} />
                    </label>
                  );
                })}
            </div>
          </div>
        );
      })}
      {value?.length === 0 && (
        <p role="alert" className="text-xs text-status-critical">
          Tick at least one feature
        </p>
      )}
      <p className="text-xs text-ink-3">Untick what this person should not use. Admin logins always have everything.</p>
      {error && (
        <p role="alert" className="text-xs text-status-critical">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** Marks a login that has less than its whole role; hover shows what it can use. */
export function FeatureTag({ features }: { features: UserListItem["features"] }) {
  if (!features) return null;
  const labels = FEATURES.filter((f) => features.includes(f.key)).map((f) => f.label);
  return (
    <span title={`Can use: ${labels.join(", ")}`} className="inline-block whitespace-nowrap rounded-full bg-surface-inset px-2 py-0.5 text-[0.6875rem] font-medium text-ink-3">
      Custom features
    </span>
  );
}
