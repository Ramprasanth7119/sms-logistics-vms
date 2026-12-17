/** Map data for the region the fleet runs in (sign-in panel, dashboard route drawing). */

/** Tamil Nadu's extent, so the dot field is a true map of the region the fleet runs in. */
export const BOX = { s: 7.9, n: 13.7, w: 76.1, e: 80.5 };
/** A simplified outline of the state, [longitude, latitude]: dots inside it are the land. */
export const OUTLINE: [number, number][] = [
  [80.33, 13.5], [79.9, 13.45], [79.55, 13.25], [79.2, 13.15], [78.85, 13.05], [78.55, 12.95], [78.3, 12.85],
  [77.95, 12.95], [77.65, 12.85], [77.75, 12.45], [77.55, 12.2], [77.75, 12.05], [77.45, 11.95], [77.1, 11.85],
  [76.85, 11.65], [76.45, 11.65], [76.25, 11.45], [76.45, 11.2], [76.75, 11.05], [76.8, 10.75], [76.95, 10.45],
  [77.2, 10.25], [77.15, 9.9], [77.25, 9.6], [77.2, 9.2], [77.15, 8.8], [77.25, 8.45], [77.55, 8.08], [77.9, 8.4],
  [78.1, 8.7], [78.35, 9.05], [78.9, 9.2], [79.35, 9.25], [78.95, 9.45], [79.05, 9.85], [79.3, 10.25], [79.85, 10.3],
  [79.85, 10.8], [79.8, 11.3], [79.75, 11.75], [79.85, 12.0], [80.05, 12.35], [80.2, 12.65], [80.3, 13.05],
];

export function onLand(lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = OUTLINE.length - 1; i < OUTLINE.length; j = i++) {
    const [xi, yi] = OUTLINE[i];
    const [xj, yj] = OUTLINE[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const TOWNS: { name: string; lat: number; lon: number }[] = [
  { name: "Chennai", lat: 13.08, lon: 80.27 },
  { name: "Kanchipuram", lat: 12.83, lon: 79.7 },
  { name: "Vellore", lat: 12.92, lon: 79.13 },
  { name: "Hosur", lat: 12.74, lon: 77.83 },
  { name: "Krishnagiri", lat: 12.52, lon: 78.21 },
  { name: "Salem", lat: 11.66, lon: 78.15 },
  { name: "Cuddalore", lat: 11.75, lon: 79.75 },
  { name: "Namakkal", lat: 11.22, lon: 78.17 },
  { name: "Erode", lat: 11.34, lon: 77.72 },
  { name: "Tiruppur", lat: 11.11, lon: 77.34 },
  { name: "Coimbatore", lat: 11.02, lon: 76.96 },
  { name: "Ooty", lat: 11.41, lon: 76.7 },
  { name: "Karur", lat: 10.96, lon: 78.08 },
  { name: "Tiruchirappalli", lat: 10.79, lon: 78.7 },
  { name: "Thanjavur", lat: 10.79, lon: 79.14 },
  { name: "Dindigul", lat: 10.36, lon: 77.98 },
  { name: "Madurai", lat: 9.93, lon: 78.12 },
  { name: "Thoothukudi", lat: 8.76, lon: 78.13 },
  { name: "Tirunelveli", lat: 8.71, lon: 77.76 },
  { name: "Nagercoil", lat: 8.18, lon: 77.41 },
];
