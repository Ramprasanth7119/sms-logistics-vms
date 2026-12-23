/**
 * AI Daily Intelligence. Facts come only from deterministic rules over the
 * dataset; the "AI" layer only explains and suggests. Every finding carries
 * the records that prove it, and nothing is applied without admin approval.
 */
import type { Severity } from "./types";
import { DAY_MS } from "./generate";
import { round } from "./random";
import { routeById } from "./routes";
import type { FleetView } from "./engine";
import { kmInWindow } from "./engine";
import { maintenanceSummary, serviceDue } from "./maintenance";

export type FindingCategory = "delay" | "temperature" | "stoppage" | "mileage" | "fuel" | "driver" | "maintenance" | "utilisation";

export interface Evidence {
  label: string;
  ref: string;
}

export interface Finding {
  id: string;
  category: FindingCategory;
  severity: Severity;
  vehicleId?: string;
  title: string;
  /** Confirmed from records. */
  facts: string[];
  /** Likely cause, clearly marked as not proven. */
  suspected?: string;
  recommendation: string;
  evidence: Evidence[];
}

export interface DailyReport {
  generatedAt: string;
  periodLabel: string;
  periodDate: string;
  stats: {
    vehiclesOperated: number;
    tripsArrived: number;
    km: number;
    delayed: number;
    avgDelayMin: number;
    tempIncidents: number;
    unexplainedStops: number;
    litres: number;
    onTimePct: number;
  };
  findings: Finding[];
  summary: string[];
}

const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

export function dailyReport(view: FleetView): DailyReport {
  const { settings: s } = view;
  const w = view.windows.yesterday;
  const reg = (id: string) => view.vehicleById.get(id)?.registration ?? id;
  const findings: Finding[] = [];

  const arrived = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= w.fromMs && Date.parse(t.actualArrival) <= w.toMs);
  const operated = new Set(view.trips.filter((t) => kmInWindow(t, w.fromMs, w.toMs) > 0).map((t) => t.vehicleId));
  const km = Math.round(view.trips.reduce((sum, t) => sum + kmInWindow(t, w.fromMs, w.toMs), 0));
  const delayed = arrived.filter((t) => t.delayMinutes >= s.delayThresholdMin).sort((a, b) => b.delayMinutes - a.delayMinutes);
  const litres = Math.round(view.ds.fuel.filter((f) => Date.parse(f.at) >= w.fromMs && Date.parse(f.at) <= w.toMs).reduce((sum, f) => sum + f.litres, 0));

  // Delays
  for (const t of delayed) {
    const r = view.ds.routes.find((x) => x.id === t.routeId) ?? routeById(t.routeId);
    findings.push({
      id: `delay-${t.id}`,
      category: "delay",
      severity: t.delayMinutes >= 120 ? "critical" : "warning",
      vehicleId: t.vehicleId,
      title: `${reg(t.vehicleId)} reached ${r.name.split(" → ")[1]} ${t.delayMinutes} min late`,
      facts: [
        `Planned arrival ${fmtTime(t.plannedArrival)}, actual ${fmtTime(t.actualArrival!)} (${r.name}).`,
        `Loading at origin took ${t.loadingWaitMinutes} min.`,
        ...t.stoppages.filter((x) => !x.explained).map((x) => `Halted ${x.minutes} min outside any geofence at ${fmtTime(x.at)}.`),
        ...(t.deviationKm > 0 ? [`Drove ${t.deviationKm} km off the planned corridor.`] : []),
      ],
      suspected: t.delayReasonConfirmed ? undefined : t.delayReason,
      recommendation: t.loadingWaitMinutes > 100
        ? `Raise the ${t.loadingWaitMinutes}-minute loading wait with the plant and ask for a fixed dock slot.`
        : t.stoppages.some((x) => !x.explained)
          ? "Call the driver for the reason of the halt; if it is a regular rest point, add it as a geofence."
          : t.deviationKm > 0
            ? "Ask the driver why the route changed; if a diversion is regular, update the planned route."
            : `No driver fault recorded. If this corridor is late again, review the ${r.standardHours} h standard time.`,
      evidence: [{ label: "Trip", ref: t.id }],
    });
  }

  // Route standard-time review: routes late on most of the last 7 days.
  const week = view.trips.filter((t) => t.actualArrival && Date.parse(t.actualArrival) >= view.today0 - 7 * DAY_MS);
  for (const r of view.ds.routes) {
    const rt = week.filter((t) => t.routeId === r.id);
    if (rt.length < 5) continue;
    const late = rt.filter((t) => t.delayMinutes >= s.delayThresholdMin);
    if (late.length / rt.length >= 0.4) {
      const avg = round(rt.reduce((sum, t) => sum + (Date.parse(t.actualArrival!) - Date.parse(t.actualDeparture!)) / 3_600_000, 0) / rt.length, 1);
      findings.push({
        id: `route-${r.id}`,
        category: "delay",
        severity: "info",
        title: `${r.name}: late on ${late.length} of ${rt.length} trips this week`,
        facts: [`Average journey ${avg} h against a ${r.standardHours} h standard.`],
        suspected: late.every((t) => !t.delayReasonConfirmed) ? "No halts or deviations recorded, so traffic or road conditions on the corridor are the likely cause." : undefined,
        recommendation: `Review the standard time for this route (suggest ${round(Math.max(avg, r.standardHours), 1)} h) or move departures earlier.`,
        evidence: late.slice(0, 4).map((t) => ({ label: "Trip", ref: t.id })),
      });
    }
  }

  // Temperature incidents that started yesterday or are ongoing.
  for (const inc of view.tempIncidents) {
    const st = Date.parse(inc.start);
    if (!(inc.isIncident && ((st >= w.fromMs && st <= w.toMs) || inc.ongoing))) continue;
    findings.push({
      id: `temp-${inc.vehicleId}-${inc.start}`,
      category: "temperature",
      severity: inc.loaded ? "critical" : "warning",
      vehicleId: inc.vehicleId,
      title: `${reg(inc.vehicleId)} above ${s.tempThresholdC} °C for ${inc.minutesAbove} min${inc.ongoing ? " (still above)" : ""}`,
      facts: [
        `Peak ${inc.maxC} °C from ${fmtTime(inc.start)}${inc.ongoing ? "" : ` to ${fmtTime(inc.end)}`}; container was ${inc.loaded ? "LOADED" : "empty"}.`,
        inc.compressorOffSamples > 0 ? `Reefer compressor reported OFF in ${inc.compressorOffSamples} readings.` : "Reefer compressor reported ON throughout.",
      ],
      suspected: inc.compressorOffSamples > 0 ? "Reefer unit fault or compressor switched off." : "Door opening or overloaded box; compressor was running.",
      recommendation: inc.loaded
        ? "Ask QA at the destination to check product temperature on arrival, and send the reefer unit for inspection before the next loading."
        : "Check the reefer before the next loading; no product was on board.",
      evidence: [{ label: "Trip", ref: inc.tripId ?? "—" }, { label: "Readings", ref: `${inc.vehicleId} ${fmtTime(inc.start)}` }],
    });
  }
  // Short excursions that did NOT become incidents: shown so the rule is visible.
  const shortOnes = view.tempIncidents.filter((i) => !i.isIncident && !i.ongoing && Date.parse(i.start) >= w.fromMs && Date.parse(i.start) <= w.toMs);
  if (shortOnes.length) {
    findings.push({
      id: "temp-short",
      category: "temperature",
      severity: "info",
      title: `${shortOnes.length} short temperature rise${shortOnes.length > 1 ? "s" : ""} stayed under the ${s.tempSustainMin}-min rule`,
      facts: shortOnes.map((i) => `${reg(i.vehicleId)}: ${i.maxC} °C for ${i.minutesAbove} min at ${fmtTime(i.start)}.`),
      recommendation: "No action needed. Watch for repeats on the same vehicle.",
      evidence: shortOnes.map((i) => ({ label: "Vehicle", ref: i.vehicleId })),
    });
  }

  // Excessive stoppages (yesterday, not already tied to a delay finding).
  for (const t of view.trips) {
    for (const st of t.stoppages) {
      const at = Date.parse(st.at);
      if (st.explained || st.minutes < s.stoppageThresholdMin || at < w.fromMs || at > w.toMs) continue;
      if (findings.some((f) => f.id === `delay-${t.id}`)) continue;
      findings.push({
        id: `stop-${t.id}-${st.at}`,
        category: "stoppage",
        severity: "warning",
        vehicleId: t.vehicleId,
        title: `${reg(t.vehicleId)} halted ${st.minutes} min outside any geofence`,
        facts: [`${fmtTime(st.at)} on ${routeById(t.routeId).name}, container ${t.legs[0]?.kind === "loaded" ? "loaded" : "empty"}.`],
        recommendation: "Ask the driver for the reason. A halt with load on board is a product and safety risk.",
        evidence: [{ label: "Trip", ref: t.id }],
      });
    }
  }

  // Low mileage (30-day full-to-full)
  for (const st of view.fuelStats30.values()) {
    if (st.achievementPct === null || st.achievementPct >= s.lowMileagePct) continue;
    const v = view.vehicleById.get(st.vehicleId)!;
    const peers = [...view.fuelStats30.values()].filter((p) => p.vehicleId !== v.id && view.vehicleById.get(p.vehicleId)?.targetKmpl === v.targetKmpl && p.kmpl !== null);
    const peerAvg = peers.length ? round(peers.reduce((sum, p) => sum + (p.kmpl ?? 0), 0) / peers.length, 2) : null;
    const score = view.driverScores.find((d) => d.driverId === v.driverId);
    findings.push({
      id: `mileage-${v.id}`,
      category: "mileage",
      severity: "warning",
      vehicleId: v.id,
      title: `${v.registration} gives ${st.kmpl} km/L (${st.achievementPct}% of target)`,
      facts: [
        `${st.litres} L for ${st.gpsKm.toLocaleString("en-IN")} GPS km in 30 days; target ${v.targetKmpl} km/L.`,
        ...(peerAvg ? [`Vehicles on routes with the same target average ${peerAvg} km/L.`] : []),
        ...(score ? [`Driver idling ${score.idlingHours} h in the period.`] : []),
      ],
      suspected: score && score.idlingHours > 8 ? "Long idling is the most likely cause." : "Likely a mechanical cause (injectors, tyre pressure or a dragging brake), because driving behaviour is normal.",
      recommendation: "Book an engine and tyre check; compare the next two full-to-full fills after the check.",
      evidence: [{ label: "Vehicle", ref: v.id }],
    });
  }

  // Fuel anomalies (last 7 days)
  for (const a of view.fuelAnomalies) {
    if (a.kind === "low_mileage" || Date.parse(a.at) < view.today0 - 7 * DAY_MS) continue;
    findings.push({
      id: `fuel-${a.kind}-${a.entryId ?? a.vehicleId}`,
      category: "fuel",
      severity: a.kind === "duplicate" ? "info" : "warning",
      vehicleId: a.vehicleId,
      title: `${reg(a.vehicleId)}: ${a.kind === "duplicate" ? "possible duplicate fuel entry" : a.kind === "over_capacity" ? "fuel entry larger than the tank" : a.kind === "odometer_backwards" ? "odometer entry went backwards" : "odometer and GPS distance disagree"}`,
      facts: [a.detail],
      recommendation: "Check the bill against the entry and correct it in the fuel register. The system will not change the entry itself.",
      evidence: [{ label: "Fuel entry", ref: a.entryId ?? a.vehicleId }],
    });
  }

  // Drivers needing attention
  for (const d of view.driverScores.filter((x) => x.band === "attention").sort((a, b) => a.score - b.score)) {
    const driver = view.ds.drivers.find((x) => x.id === d.driverId)!;
    findings.push({
      id: `driver-${d.driverId}`,
      category: "driver",
      severity: "warning",
      vehicleId: driver.vehicleId,
      title: `${driver.name} scored ${d.score}/100 this month`,
      facts: [
        `${d.overspeed} overspeeding, ${d.harshBraking} harsh braking and ${d.harshAcceleration} harsh acceleration events in ${d.trips} trips (simulated provider events).`,
        `On time ${d.onTimePct}% (${d.excusedDelays} traffic delays not counted against the driver).`,
      ],
      recommendation: "Hold a short coaching talk on speed and braking; review again after two weeks.",
      evidence: [{ label: "Driver", ref: d.driverId }],
    });
  }

  // Maintenance: expired documents, overdue service, repeat breakdowns
  for (const doc of view.docs.filter((x) => x.status === "expired")) {
    findings.push({
      id: `doc-${doc.vehicleId}-${doc.kind}`,
      category: "maintenance",
      severity: "critical",
      vehicleId: doc.vehicleId,
      title: `${reg(doc.vehicleId)}: ${doc.kind} expired ${Math.abs(doc.daysLeft)} days ago`,
      facts: [`${doc.kind} ${doc.number} was valid till ${doc.expiresOn}.`],
      recommendation: "Renew before the next dispatch. Running without it risks a fine and an insurance claim being refused.",
      evidence: [{ label: "Document", ref: doc.number }],
    });
  }
  const since = new Date(view.nowMs - 120 * DAY_MS).toISOString().slice(0, 10);
  for (const m of maintenanceSummary(view.vehicles, view.ds.maintenance, since).filter((x) => x.breakdowns >= 2)) {
    findings.push({
      id: `repeat-${m.vehicleId}`,
      category: "maintenance",
      severity: "warning",
      vehicleId: m.vehicleId,
      title: `${reg(m.vehicleId)}: ${m.breakdowns} breakdowns in 120 days`,
      facts: [`₹${m.totalCost.toLocaleString("en-IN")} spent on maintenance in the period.`],
      recommendation: "Do a full inspection at an authorised workshop instead of roadside repairs.",
      evidence: [{ label: "Vehicle", ref: m.vehicleId }],
    });
  }
  for (const v of view.vehicles) {
    const sd = serviceDue(v);
    if (sd.status === "overdue") {
      findings.push({ id: `svc-${v.id}`, category: "maintenance", severity: "info", vehicleId: v.id, title: `${v.registration}: service overdue by ${Math.abs(sd.kmLeft).toLocaleString("en-IN")} km`, facts: [`Next service was due at ${v.nextServiceKm.toLocaleString("en-IN")} km.`], recommendation: "Plan the service on the next rest day.", evidence: [{ label: "Vehicle", ref: v.id }] });
    }
  }

  // Under-utilised vehicles (30 days)
  const tripsPerVehicle = view.vehicles.map((v) => ({ v, n: view.trips.filter((t) => t.vehicleId === v.id && t.actualReturn && Date.parse(t.actualReturn) >= view.windows.last30.fromMs).length, km: view.fuelStats30.get(v.id)?.gpsKm ?? 0 }));
  for (const route of view.ds.routes) {
    const group = tripsPerVehicle.filter((x) => view.ds.trips.some((t) => t.vehicleId === x.v.id && t.routeId === route.id));
    if (group.length < 2) continue;
    const median = [...group].sort((a, b) => a.n - b.n)[Math.floor(group.length / 2)]!.n;
    for (const g of group) {
      if (median > 0 && g.n <= median * 0.75) {
        findings.push({ id: `util-${g.v.id}`, category: "utilisation", severity: "info", vehicleId: g.v.id, title: `${g.v.registration} ran ${g.n} trips in 30 days (route median ${median})`, facts: [`${g.km.toLocaleString("en-IN")} km against a route median of ${median} trips.`], recommendation: "Check for idle days; consider moving this vehicle to a busier route.", evidence: [{ label: "Vehicle", ref: g.v.id }] });
      }
    }
  }

  const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const tempCount = findings.filter((f) => f.category === "temperature" && f.severity !== "info").length;
  const stops = view.trips.reduce((sum, t) => sum + t.stoppages.filter((x) => !x.explained && x.minutes >= s.stoppageThresholdMin && Date.parse(x.at) >= w.fromMs && Date.parse(x.at) <= w.toMs).length, 0);
  const onTimePct = arrived.length ? round(((arrived.length - delayed.length) / arrived.length) * 100, 0) : 100;
  const avgDelay = delayed.length ? Math.round(delayed.reduce((sum, t) => sum + t.delayMinutes, 0) / delayed.length) : 0;
  const worst = delayed[0];

  const summary = [
    `${operated.size} vehicles ran ${km.toLocaleString("en-IN")} km yesterday and ${arrived.length} trips reached their destination; ${onTimePct}% were on time.`,
    delayed.length
      ? `${delayed.length} trips were late by ${avgDelay} min on average. The longest was ${reg(worst!.vehicleId)} on ${routeById(worst!.routeId).name} (${worst!.delayMinutes} min${worst!.delayReasonConfirmed ? `: ${worst!.delayReason}` : ", cause not proven"}).`
      : "No trip was late beyond the threshold.",
    tempCount
      ? `${tempCount} cold-chain incident${tempCount > 1 ? "s need" : " needs"} attention; product checks are recommended where the container was loaded.`
      : `No container stayed above ${s.tempThresholdC} °C for ${s.tempSustainMin} minutes.`,
    `${findings.filter((f) => f.severity === "critical").length} critical and ${findings.filter((f) => f.severity === "warning").length} warning items are listed below. Each one shows the records it is based on; nothing changes until an admin approves it.`,
  ];

  return {
    generatedAt: new Date(view.today0 + 8 * 3_600_000).toISOString(),
    periodLabel: fmtDate(w.fromMs + 5.5 * 3_600_000),
    periodDate: new Date(w.fromMs + 5.5 * 3_600_000).toISOString().slice(0, 10),
    stats: { vehiclesOperated: operated.size, tripsArrived: arrived.length, km, delayed: delayed.length, avgDelayMin: avgDelay, tempIncidents: tempCount, unexplainedStops: stops, litres, onTimePct },
    findings,
    summary,
  };
}
