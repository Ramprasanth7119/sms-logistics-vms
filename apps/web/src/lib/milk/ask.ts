/** "Ask about the report": keyword search over today's findings. No language model; it never uses data outside the report. */
import type { Finding, FindingCategory } from "./report";
import type { Vehicle } from "./types";

export interface Answer {
  q: string;
  text: string;
  refs: Finding[];
}

const KEYWORDS: { words: string[]; cats: FindingCategory[]; label: string }[] = [
  { words: ["delay", "late", "delayed", "eta"], cats: ["delay"], label: "delays" },
  { words: ["temperature", "temp", "cold", "reefer", "breach", "°c"], cats: ["temperature"], label: "temperature" },
  { words: ["mileage", "km/l", "kmpl", "diesel", "fuel"], cats: ["mileage", "fuel"], label: "mileage and fuel" },
  { words: ["stop", "stoppage", "halt", "halted"], cats: ["stoppage"], label: "stoppages" },
  { words: ["driver", "drivers", "speeding", "braking"], cats: ["driver"], label: "drivers" },
  { words: ["maintenance", "service", "breakdown", "insurance", "fc", "puc", "permit", "document"], cats: ["maintenance"], label: "maintenance" },
  { words: ["utilis", "utiliz", "idle", "underused", "under-used"], cats: ["utilisation"], label: "vehicle use" },
];

const norm = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();

export function answer(q: string, findings: Finding[], vehicles: Vehicle[]): Answer {
  const text = q.toLowerCase();
  const nq = norm(q);
  const veh = vehicles.find((v) => nq.includes(norm(v.registration)));
  if (veh) {
    const refs = findings.filter((f) => f.vehicleId === veh.id);
    return refs.length
      ? { q, text: `${refs.length} item${refs.length > 1 ? "s" : ""} in today's report for ${veh.registration}:`, refs }
      : { q, text: `Not in today's records: the report has no finding for ${veh.registration}.`, refs: [] };
  }
  const hit = KEYWORDS.filter((k) => k.words.some((w) => text.includes(w)));
  if (hit.length) {
    const cats = new Set(hit.flatMap((h) => h.cats));
    const refs = findings.filter((f) => cats.has(f.category));
    const about = hit.map((h) => h.label).join(" and ");
    return refs.length
      ? { q, text: `${refs.length} finding${refs.length > 1 ? "s" : ""} about ${about} in today's report:`, refs }
      : { q, text: `Not in today's records: no ${about} findings today.`, refs: [] };
  }
  return { q, text: "Not in today's records. Ask about a vehicle number, delays, temperature, mileage, stoppages, drivers or maintenance.", refs: [] };
}
