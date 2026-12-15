"use client";

import { BOX, onLand, TOWNS } from "@/components/common/tn-map";

type LatLng = { lat: number; lng: number };

export const W = 300;
// Degrees of longitude are shorter than degrees of latitude this far south (cos 11° ≈ 0.98).
export const H = Math.round((W * (BOX.n - BOX.s)) / ((BOX.e - BOX.w) * 0.98));
const STEP = 0.11;
export const x = (lng: number) => ((lng - BOX.w) / (BOX.e - BOX.w)) * W;
export const y = (lat: number) => ((BOX.n - lat) / (BOX.n - BOX.s)) * H;

/** The dot field, drawn once: each dot is a zero-length stroke with a round cap (two paths, not 1,800 circles). */
export const FIELD = (() => {
  let land = "";
  let sea = "";
  for (let lat = BOX.n - STEP / 2; lat > BOX.s; lat -= STEP) {
    for (let lng = BOX.w + STEP / 2; lng < BOX.e; lng += STEP) {
      const d = `M${x(lng).toFixed(1)} ${y(lat).toFixed(1)}h0`;
      if (onLand(lng, lat)) land += d;
      else sea += d;
    }
  }
  return { land, sea };
})();

/** Place names arrive in capitals from the sheets: "PERAMBALUR TCR" reads "Perambalur TCR" (short codes stay). */
export const place = (s: string | null | undefined) =>
  s ? s.split(/\s+/).map((w) => (w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase())).join(" ") : "—";

/**
 * The trip on a dot map of Tamil Nadu: the lane from loading point to destination, the part already
 * driven in the brand colour, and the truck at its last GPS position. Drawn from the trip's stop
 * coordinates; nothing here is decorative except the land dots.
 */
export function RouteMap({ from, to, at, fromName, toName }: { from: LatLng; to: LatLng; at: LatLng | null; fromName: string | null; toName: string | null }) {
  // Towns for orientation, except those sitting on the trip's two ends.
  const clear = (t: { lat: number; lon: number }, p: LatLng) => Math.hypot(x(t.lon) - x(p.lng), y(t.lat) - y(p.lat)) > 18;
  const towns = TOWNS.filter((t) => clear(t, from) && clear(t, to));
  // Framed on the trip (the panel is portrait, about 2:3), never closer than about 2.5° of latitude.
  const pts = [from, to, ...(at ? [at] : [])];
  const xs = pts.map((p) => x(p.lng));
  const ys = pts.map((p) => y(p.lat));
  let w = Math.max(...xs) - Math.min(...xs) + 120;
  let h = Math.max(...ys) - Math.min(...ys) + 120;
  h = Math.max(h, 170, w / 0.66);
  w = Math.max(w, h * 0.66);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const k = w / W; // map units per screen unit of the full map: keeps marks the same size at any zoom
  const label = (p: LatLng, name: string | null, key: string) => {
    if (!name) return null;
    const right = x(p.lng) < cx + w * 0.12;
    return (
      <text key={key} x={x(p.lng) + (right ? 10 : -10) * k} y={y(p.lat) + 4 * k} textAnchor={right ? "start" : "end"} className="ds-map-label" style={{ fontSize: 11 * k }}>
        {place(name)}
      </text>
    );
  };
  return (
    <svg className="ds-map" viewBox={`${cx - w / 2} ${cy - h / 2} ${w} ${h}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <path d={FIELD.sea} className="ds-map-sea" />
      <path d={FIELD.land} className="ds-map-land" />
      {towns.map((t) => (
        <circle key={t.name} cx={x(t.lon)} cy={y(t.lat)} r={2.2 * k} className="ds-map-town" />
      ))}
      <line x1={x(from.lng)} y1={y(from.lat)} x2={x(to.lng)} y2={y(to.lat)} className="ds-map-lane" />
      {at && <line x1={x(from.lng)} y1={y(from.lat)} x2={x(at.lng)} y2={y(at.lat)} className="ds-map-done" />}
      <circle cx={x(from.lng)} cy={y(from.lat)} r={4 * k} className="ds-map-end" />
      <circle cx={x(to.lng)} cy={y(to.lat)} r={6 * k} className="ds-map-dest" />
      {label(from, fromName, "from")}
      {label(to, toName, "to")}
      {at && (
        <>
          <circle cx={x(at.lng)} cy={y(at.lat)} r={13 * k} className="ds-map-halo" />
          <circle cx={x(at.lng)} cy={y(at.lat)} r={6.5 * k} className="ds-map-truck" />
        </>
      )}
    </svg>
  );
}
