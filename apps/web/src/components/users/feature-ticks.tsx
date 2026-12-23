import type { RoleItem, UserListItem } from "@vms/contracts";
import { FEATURES, featuresOfRole, type FeatureKey } from "@vms/permissions";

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
    <fieldset className="grid min-w-0 gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">Features</legend>
      <div className="grid grid-cols-1 gap-1 rounded-xl bg-surface-inset p-2 sm:grid-cols-2">
        {FEATURES.filter((f) => offered.includes(f.key)).map((f) => (
          <label key={f.key} className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2 text-sm hover:bg-surface-sunken">
            <input type="checkbox" name="feature" className="mt-0.5 size-4 shrink-0 accent-primary" checked={ticked.includes(f.key)} onChange={() => toggle(f.key)} />
            <span className="min-w-0 break-words">
              <span className="block">{f.label}</span>
              <span className="block text-xs text-ink-3">{f.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {value?.length === 0 ? (
        <p role="alert" className="text-xs text-status-critical">
          Tick at least one feature to save.
        </p>
      ) : (
        <p className="text-xs text-ink-3">Untick anything this person should not use.</p>
      )}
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
