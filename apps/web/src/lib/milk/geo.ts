import type { Geofence } from "./types";

const R = 6371;

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function pathLengthKm(path: [number, number][]): number {
  let km = 0;
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1]!;
    const q = path[i]!;
    km += haversineKm({ lng: p[0], lat: p[1] }, { lng: q[0], lat: q[1] });
  }
  return km;
}

/** Point at fraction t (0..1) along a path, with heading in degrees. */
export function pointAlong(path: [number, number][], t: number): { lng: number; lat: number; heading: number } {
  const total = pathLengthKm(path);
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1]!;
    const q = path[i]!;
    const seg = haversineKm({ lng: p[0], lat: p[1] }, { lng: q[0], lat: q[1] });
    if (target <= seg || i === path.length - 1) {
      const f = seg === 0 ? 0 : Math.min(1, target / seg);
      const heading = (Math.atan2(q[0] - p[0], q[1] - p[1]) * 180) / Math.PI;
      return { lng: p[0] + (q[0] - p[0]) * f, lat: p[1] + (q[1] - p[1]) * f, heading: (heading + 360) % 360 };
    }
    target -= seg;
  }
  const last = path[path.length - 1]!;
  return { lng: last[0], lat: last[1], heading: 0 };
}

/**
 * Geofences: plausible South-India locations. Names describe the role of the
 * place; they are not claims about any company's actual facilities.
 */
export const GEOFENCES: Geofence[] = [
  // Hatsun A/C container network (Tamil Nadu)
  { id: "GF-UTH", name: "Uthiyur Plant", kind: "plant", clientId: "hatsun", lat: 10.893, lng: 77.585, radiusM: 600, town: "Uthiyur" },
  { id: "GF-VEL", name: "Vellichanthai Plant", kind: "plant", clientId: "hatsun", lat: 11.137, lng: 79.077, radiusM: 600, town: "Ariyalur" },
  { id: "GF-SLM", name: "Salem Chilling Centre", kind: "plant", clientId: "hatsun", lat: 11.664, lng: 78.146, radiusM: 500, town: "Salem" },
  { id: "GF-CHN", name: "Chennai Ambattur DC", kind: "dc", clientId: "hatsun", lat: 13.114, lng: 80.155, radiusM: 400, town: "Chennai" },
  { id: "GF-CBE", name: "Coimbatore DC", kind: "dc", clientId: "hatsun", lat: 11.017, lng: 76.956, radiusM: 400, town: "Coimbatore" },
  { id: "GF-MDU", name: "Madurai DC", kind: "dc", clientId: "hatsun", lat: 9.925, lng: 78.119, radiusM: 400, town: "Madurai" },
  { id: "GF-TRY", name: "Trichy DC", kind: "dc", clientId: "hatsun", lat: 10.805, lng: 78.686, radiusM: 400, town: "Tiruchirappalli" },
  { id: "GF-BLR", name: "Bengaluru Hosur Road DC", kind: "dc", clientId: "hatsun", lat: 12.861, lng: 77.665, radiusM: 400, town: "Bengaluru" },
  // Elanadu A/C containers (Kerala to Tamil Nadu)
  { id: "GF-ELN", name: "Elanadu Plant", kind: "plant", clientId: "elanadu", lat: 10.621, lng: 76.413, radiusM: 600, town: "Elanad" },
  { id: "GF-KCH", name: "Kochi DC", kind: "dc", clientId: "elanadu", lat: 10.016, lng: 76.341, radiusM: 400, town: "Kochi" },
  // Shreeja milk tankers (Chittoor collection belt to unloading dairies)
  { id: "GF-PLM", name: "Palamaner BMC", kind: "collection", clientId: "shreeja", lat: 13.2, lng: 78.748, radiusM: 400, town: "Palamaner" },
  { id: "GF-PUN", name: "Punganur BMC", kind: "collection", clientId: "shreeja", lat: 13.366, lng: 78.575, radiusM: 400, town: "Punganur" },
  { id: "GF-MDP", name: "Madanapalle BMC", kind: "collection", clientId: "shreeja", lat: 13.55, lng: 78.503, radiusM: 400, town: "Madanapalle" },
  { id: "GF-KUP", name: "Kuppam BMC", kind: "collection", clientId: "shreeja", lat: 12.749, lng: 78.343, radiusM: 400, town: "Kuppam" },
  { id: "GF-TPT", name: "Tirupati Yard", kind: "collection", clientId: "shreeja", lat: 13.629, lng: 79.419, radiusM: 500, town: "Tirupati" },
  { id: "GF-KMF", name: "KMF Dairy (unloading)", kind: "unloading", clientId: "shreeja", lat: 12.935, lng: 77.548, radiusM: 500, town: "Bengaluru" },
  { id: "GF-SKA", name: "SKA Dairy (unloading)", kind: "unloading", clientId: "shreeja", lat: 12.518, lng: 78.214, radiusM: 500, town: "Krishnagiri" },
  { id: "GF-BTP", name: "Bathalapalli CC (unloading)", kind: "unloading", clientId: "shreeja", lat: 14.363, lng: 77.889, radiusM: 500, town: "Bathalapalli" },
  // Shared
  { id: "GF-FUEL-KRR", name: "Karur Fuel Point", kind: "fuel", lat: 10.957, lng: 78.081, radiusM: 250, town: "Karur" },
  { id: "GF-FUEL-KGI", name: "Krishnagiri Fuel Point", kind: "fuel", lat: 12.53, lng: 78.225, radiusM: 250, town: "Krishnagiri" },
  { id: "GF-WS-SLM", name: "Salem Workshop", kind: "workshop", lat: 11.646, lng: 78.17, radiusM: 300, town: "Salem" },
];

export function geofence(id: string): Geofence {
  const g = GEOFENCES.find((x) => x.id === id);
  if (!g) throw new Error(`Unknown geofence ${id}`);
  return g;
}

/** Waypoint towns that make routes follow the real highway corridors roughly. */
export const WAYPOINTS: Record<string, [number, number]> = {
  Dharapuram: [77.531, 10.737],
  Palladam: [77.286, 10.991],
  Karur: [78.081, 10.957],
  Namakkal: [78.167, 11.219],
  Dindigul: [77.98, 10.362],
  Vellore: [79.132, 12.916],
  Krishnagiri: [78.214, 12.518],
  Hosur: [77.825, 12.736],
  Perambalur: [78.88, 11.234],
  Villupuram: [79.492, 11.939],
  Tindivanam: [79.645, 12.235],
  Thrissur: [76.214, 10.527],
  Palakkad: [76.654, 10.786],
  Chittoor: [79.1, 13.217],
  Mulbagal: [78.394, 13.163],
  Kolar: [78.13, 13.136],
  Anantapur: [77.6, 14.681],
  Kadiri: [78.163, 14.112],
  Sankari: [77.869, 11.476],
};
