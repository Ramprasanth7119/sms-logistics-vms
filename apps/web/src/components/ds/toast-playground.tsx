"use client";

/** The toast playground: where toasts land, which page they sit on, every kind, and the queue at work. */

import * as React from "react";
import { MapPin } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button, Segmented } from "./primitives";
import { openToastList, setToastPage, setToastPosition, toast, useToastPage, useToasts, type ToastPage, type ToastPosition } from "./toast";

const SPOTS: { value: ToastPosition; label: string }[] = [
  { value: "top-left", label: "Top left" },
  { value: "top-center", label: "Top centre" },
  { value: "top-right", label: "Top right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "bottom-center", label: "Bottom centre" },
  { value: "bottom-right", label: "Bottom right" },
];

type Kind = "success" | "error" | "warning" | "info" | "action" | "icon" | "promise";

const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));

const goToTrips = () => document.getElementById("trips")?.scrollIntoView({ behavior: "smooth" });

const KINDS: { value: Kind; label: string; code: string; fire: (rejects: boolean) => void }[] = [
  {
    value: "success",
    label: "Success",
    code: `toast.done({
  title: "Trip delivered",
  journey: { subject: "MRF Tiruvottiyur → Guntur", kind: "Trip TR-2412 · TN36CA2087",
             from: "06:10", to: "19:42", took: "13 h 32 min", chip: "412 km", lead: "On time" },
  action: { label: "View trip", onClick: openTrip },
});`,
    fire: () =>
      toast.done({
        title: "Trip delivered",
        journey: {
          subject: "MRF Tiruvottiyur → Guntur",
          kind: "Trip TR-2412 · TN36CA2087",
          from: "06:10",
          to: "19:42",
          took: "13 h 32 min",
          chip: "412 km",
          lead: "On time",
        },
        action: { label: "View trip", onClick: goToTrips },
      }),
  },
  {
    value: "error",
    label: "Error",
    code: `toast.failed({
  title: "Advance not paid",
  reason: "The bank did not answer. Nothing left the account.",
  retry: payAgain,
});`,
    fire: () =>
      toast.failed({
        title: "Advance not paid",
        reason: "The bank did not answer. Nothing left the account.",
        retry: () => toast.saved({ title: "Advance paid · ₹6,000", description: "TN36CA2087 · Murugan S" }),
      }),
  },
  {
    value: "warning",
    label: "Warning",
    code: `toast.warning({ title: "Permit ends in 3 days", description: "TN36CA2087 · national permit renews 16 Dec" });`,
    fire: () => toast.warning({ title: "Permit ends in 3 days", description: "TN36CA2087 · national permit renews 16 Dec" }),
  },
  {
    value: "info",
    label: "Info",
    code: `toast.note({ title: "Rate card updated", description: "6 lanes changed; new trips use the new rates" });`,
    fire: () => toast.note({ title: "Rate card updated", description: "6 lanes changed; new trips use the new rates" }),
  },
  {
    value: "action",
    label: "Action",
    code: `toast.saved({
  title: "Advance paid · ₹8,500",
  description: "TN52AF1190 · Karthikeyan R",
  undo: () => api.advances.reverse(id),   // works once; the toast turns into "Undone"
});`,
    fire: () => toast.saved({ title: "Advance paid · ₹8,500", description: "TN52AF1190 · Karthikeyan R", undo: () => wait(500) }),
  },
  {
    value: "icon",
    label: "Icon",
    code: `toast.note({
  title: "TN52AF1190 reached Guntur",
  description: "Entered the MRF Guntur geofence at 19:42",
  icon: <MapPin />,
});`,
    fire: () =>
      toast.note({
        title: "TN52AF1190 reached Guntur",
        description: "Entered the MRF Guntur geofence at 19:42",
        icon: <MapPin aria-hidden="true" className="ds-toast-glyph" strokeWidth={2.5} />,
      }),
  },
  {
    value: "promise",
    label: "Promise",
    code: `toast.running(api.exports.booking(month), {
  title: "Building the Booking sheet",
  done: (file) => \`\${file.rows} trips exported\`,
  failed: "Export failed",
  reason: () => "The server took too long. Try a shorter date range.",
});`,
    fire: (rejects) =>
      void toast
        .running(wait(2200).then(() => (rejects ? Promise.reject(new Error("timeout")) : 124)), {
          title: "Building the Booking sheet",
          done: (rows) => `${rows} trips exported`,
          failed: "Export failed",
          reason: () => "The server took too long. Try a shorter date range.",
        })
        .catch(() => undefined),
  },
];

export function ToastPlayground() {
  const { position, page, showing, waiting, unread } = useToasts();
  const tone = useToastPage();
  const [last, setLast] = React.useState<Kind>("success");
  const [rejects, setRejects] = React.useState<"resolves" | "rejects">("resolves");
  const kind = KINDS.find((k) => k.value === last)!;

  const fire = (k: (typeof KINDS)[number]) => {
    setLast(k.value);
    k.fire(rejects === "rejects");
  };

  return (
    <div className="ds-tp">
      <div className="ds-tp-screen" data-page={tone} role="radiogroup" aria-label="Where toasts land">
        {SPOTS.map((s) => (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={position === s.value}
            aria-label={s.label}
            className={cn("ds-tp-spot", `ds-tp-spot--${s.value}`)}
            onClick={() => setToastPosition(s.value)}
          >
            <i aria-hidden="true" />
          </button>
        ))}
        <div className="ds-tp-screen-text" aria-live="polite">
          <b>{SPOTS.find((s) => s.value === position)?.label}</b>
          <span>{tone === "light" ? "Light page, ink toast" : "Dark page, paper toast"}</span>
        </div>
      </div>

      <div className="ds-tp-panel">
        <div className="ds-tp-group">
          <p className="ds-label">Page</p>
          <Segmented<ToastPage>
            id="tp-page"
            label="Page the toast sits on"
            value={page}
            onChange={setToastPage}
            items={[
              { value: "auto", label: "Follow app" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </div>

        <div className="ds-tp-group">
          <p className="ds-label">Send one</p>
          <div className="ds-tp-kinds">
            {KINDS.map((k) => (
              <Button key={k.value} variant={k.value === last ? "primary" : "secondary"} size="md" onClick={() => fire(k)}>
                {k.label}
              </Button>
            ))}
          </div>
          {last === "promise" && (
            <Segmented<"resolves" | "rejects">
              id="tp-promise"
              label="How the promise ends"
              value={rejects}
              onChange={setRejects}
              items={[
                { value: "resolves", label: "Resolves" },
                { value: "rejects", label: "Rejects" },
              ]}
            />
          )}
        </div>

        <div className="ds-tp-group">
          <p className="ds-label">The queue</p>
          <div className="ds-row">
            <Button
              variant="soft"
              size="md"
              onClick={() => {
                toast.saved({ title: "Trip created", description: "TN52AF1190 · Tiruvottiyur → Guntur" });
                toast.warning({ title: "Diesel above the lane norm", description: "TN36CA2087 · 18% over on the last fill" });
                toast.note({ title: "Driver joined the app", description: "Murugan S can now see his advances" });
                toast.failed({ title: "Toll not matched", reason: "FASTag entry ₹1,240 has no trip on 11 Dec." });
                toast.saved({ title: "Fuel entry saved", description: "168 L at Ennore" });
              }}
            >
              Send five at once
            </Button>
            <Button variant="soft" size="md" onClick={() => [0, 1, 2].forEach(() => toast.saved({ title: "Row saved", description: "Daily board · 12 Dec" }))}>
              Same save three times
            </Button>
            <Button variant="ghost" size="md" onClick={() => toast.clear()}>
              Clear
            </Button>
            <Button variant="ghost" size="md" onClick={openToastList}>
              Open the list
            </Button>
          </div>
          <dl className="ds-tp-stats">
            <div>
              <dt>On screen</dt>
              <dd>{showing ? "1" : "0"}</dd>
            </div>
            <div>
              <dt>Waiting</dt>
              <dd>{waiting}</dd>
            </div>
            <div>
              <dt>Unread</dt>
              <dd>{unread}</dd>
            </div>
          </dl>
        </div>

        <pre className="ds-tp-code" aria-label={`Code for the ${kind.label} toast`}>
          <code>{kind.code}</code>
        </pre>
      </div>
    </div>
  );
}
