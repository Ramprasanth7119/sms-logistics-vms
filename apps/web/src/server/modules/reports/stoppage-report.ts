import "server-only";
import type { ReportColumn } from "@vms/contracts";
import { vehicleMovement } from "@/server/modules/tracking/stoppage.service";

/**
 * Stoppage and distance of one vehicle: the summary as heading rows (so the screen, print, CSV and
 * Excel all carry it), then one row per stop.
 */

export const STOPPAGE_MAX_DAYS = 31;

type Row = Record<string, string | number | null>;

const column = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });

const duration = (ms: number) => {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

export async function buildStoppageReport(vehicleId: string, from: Date, to: Date): Promise<{ columns: ReportColumn[]; rows: Row[] }> {
  const m = await vehicleMovement(vehicleId, from, to);
  const columns = [column("label", "Stop"), column("from", "From", "datetime"), column("to", "To", "datetime"), column("duration", "Duration / value"), column("place", "Location / zone")];
  if (!m.points) return { columns, rows: [] };

  const stops = m.stops.map((s, i) => ({
    label: String(i + 1),
    from: s.from.toISOString(),
    to: s.to.toISOString(),
    duration: duration(s.to.getTime() - s.from.getTime()),
    place: s.zones.length ? s.zones.join(", ") : `${s.latitude.toFixed(5)}, ${s.longitude.toFixed(5)}`,
    ms: s.to.getTime() - s.from.getTime(),
  }));
  const longest = stops.reduce<(typeof stops)[number] | null>((best, s) => (best && best.ms >= s.ms ? best : s), null);
  const summary = (label: string, value: string, more: Row = {}): Row => ({ _kind: "group", label, from: null, to: null, duration: value, place: null, ...more });

  return {
    columns,
    rows: [
      summary("Vehicle", m.registrationNumber),
      ...(m.simulated ? [summary("GPS data", "Simulated (demo)")] : []),
      summary("Number of stops", String(stops.length)),
      summary("Total stopped time", duration(m.stoppedMs)),
      summary("Longest stop", longest?.duration ?? "—", longest ? { from: longest.from, to: longest.to, place: longest.place } : {}),
      summary("Distance driven", `${m.distanceKm.toFixed(1)} km`),
      summary("Running time", duration(m.runningMs)),
      summary("Idle time (engine on)", m.idleMs === null ? "Not reported by GPS" : duration(m.idleMs)),
      ...stops.map(({ ms: _ms, ...row }) => row),
    ],
  };
}
