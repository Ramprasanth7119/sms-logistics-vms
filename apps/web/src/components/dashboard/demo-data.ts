import type { DashboardOverview, DashboardOverviewLiveTruck, TripPaymentSummary } from "@vms/contracts";

/*
 * Sample figures for the dashboard's "Demo data" switch, so a full fleet can be shown before real
 * trips exist. Built in the browser only: nothing here is sent to the server or saved. Fixed
 * numbers (no randomness) so the screen is the same on every refresh; the months follow today.
 */

const money = (n: number) => n.toFixed(2);

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function daysIn(month: string): number {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** A running total that grows by about `perDay`, with a steady weekly rhythm instead of a straight line. */
function runningTotal(days: number, perDay: number): string[] {
  let sum = 0;
  return Array.from({ length: days }, (_, i) => {
    sum += perDay * (1 + 0.28 * Math.sin(i * 0.9) + (i % 7 === 6 ? -0.45 : 0));
    return money(sum);
  });
}

const PLACES = {
  chennai: { lat: 13.0827, lng: 80.2707 },
  madurai: { lat: 9.9252, lng: 78.1198 },
  coimbatore: { lat: 11.0168, lng: 76.9558 },
  hosur: { lat: 12.7409, lng: 77.8253 },
  trichy: { lat: 10.7905, lng: 78.7047 },
  salem: { lat: 11.6643, lng: 78.146 },
  puducherry: { lat: 11.9416, lng: 79.8083 },
  tirunelveli: { lat: 8.7139, lng: 77.7567 },
  vellore: { lat: 12.9165, lng: 79.1325 },
  erode: { lat: 11.341, lng: 77.7172 },
} as const;
type Place = keyof typeof PLACES;
const title = (p: Place) => p[0]!.toUpperCase() + p.slice(1);

const TRUCKS: { reg: string; model: string; driver: string; from: Place; to: Place; progress: number; speed: number | null; status: string; tonnes: number }[] = [
  { reg: "TN 28 BK 4417", model: "Tata Signa 4825", driver: "S. Murugan", from: "chennai", to: "madurai", progress: 0.62, speed: 58, status: "in_transit", tonnes: 24 },
  { reg: "TN 45 AZ 1180", model: "Ashok Leyland 3520", driver: "R. Prakash", from: "chennai", to: "coimbatore", progress: 0.41, speed: 64, status: "in_transit", tonnes: 21 },
  { reg: "TN 70 CF 9021", model: "BharatBenz 3528", driver: "K. Selvam", from: "hosur", to: "chennai", progress: 0.77, speed: 49, status: "in_transit", tonnes: 18 },
  { reg: "TN 30 DM 5532", model: "Tata Signa 4825", driver: "A. Rajesh", from: "trichy", to: "chennai", progress: 0.28, speed: 0, status: "in_transit", tonnes: 25 },
  { reg: "TN 38 BX 7764", model: "Eicher Pro 6028", driver: "M. Karthik", from: "coimbatore", to: "salem", progress: 0.55, speed: 61, status: "in_transit", tonnes: 16 },
  { reg: "TN 72 AQ 3309", model: "Ashok Leyland 3520", driver: "P. Senthil", from: "chennai", to: "puducherry", progress: 0.83, speed: 52, status: "in_transit", tonnes: 20 },
  { reg: "TN 59 CK 2245", model: "BharatBenz 3528", driver: "V. Anand", from: "madurai", to: "tirunelveli", progress: 0.35, speed: 57, status: "in_transit", tonnes: 22 },
  { reg: "TN 23 BR 8810", model: "Tata Signa 4825", driver: "G. Ramesh", from: "vellore", to: "chennai", progress: 1, speed: 0, status: "arrived", tonnes: 23 },
  { reg: "TN 33 AW 6672", model: "Eicher Pro 6028", driver: "L. Dinesh", from: "erode", to: "hosur", progress: 0, speed: 0, status: "dispatched", tonnes: 0 },
];

function liveTrucks(now: Date): DashboardOverviewLiveTruck[] {
  return TRUCKS.map((t, i) => {
    const a = PLACES[t.from];
    const b = PLACES[t.to];
    const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
    const lat = a.lat + (b.lat - a.lat) * t.progress;
    const lng = a.lng + (b.lng - a.lng) * t.progress;
    const roadKm = Math.round(Math.hypot(b.lat - a.lat, b.lng - a.lng) * 125);
    const mileage = [3.6, 3.9, 3.7, 4.1, 3.8, 4.0].map((m) => Math.round((m + (i % 3) * 0.1) * 10) / 10);
    return {
      vehicleId: `demo-truck-${i + 1}`,
      registrationNumber: t.reg,
      model: t.model,
      driver: { id: `demo-driver-${i + 1}`, name: t.driver },
      trip: {
        id: `demo-trip-${i + 1}`,
        code: `TRP-${4810 + i}`,
        status: t.status,
        origin: title(t.from),
        destination: title(t.to),
        startedAt: t.status === "dispatched" ? null : at(240 + i * 55),
        reachedAt: t.status === "arrived" ? at(35) : null,
      },
      route: { from: a, to: b },
      position: t.status === "dispatched" ? { lat: a.lat, lng: a.lng, at: at(4), speedKph: 0, moving: false, live: true } : { lat, lng, at: at(1 + (i % 4)), speedKph: t.speed, moving: (t.speed ?? 0) > 0, live: true },
      kmLeft: t.status === "in_transit" ? Math.round(roadKm * (1 - t.progress)) : null,
      drivingMinutesToday: t.status === "dispatched" ? 0 : 140 + i * 23,
      payload: t.tonnes ? { tonnes: t.tonnes, capacityTonnes: 25 } : null,
      mileage,
      kmPerLitre: Math.round((mileage.reduce((s, m) => s + m, 0) / mileage.length) * 10) / 10,
      litresThisMonth: 1180 + i * 95,
      papers: [
        { key: "insurance", label: "Insurance", daysLeft: 210 - i * 17, pct: Math.round(((210 - i * 17) / 365) * 100) },
        { key: "fitness", label: "Fitness", daysLeft: 96 + i * 9, pct: Math.round(((96 + i * 9) / 365) * 100) },
        { key: "permit", label: "Permit", daysLeft: 300 - i * 21, pct: Math.round(((300 - i * 21) / 365) * 100) },
        { key: "service", label: "Service", daysLeft: 12 + i * 3, pct: Math.round(((12 + i * 3) / 90) * 100) },
      ],
    };
  });
}

/** A full dashboard for the fleet of 44 trucks, dated around `today` (YYYY-MM-DD). */
export function demoOverview(today: string, now = new Date()): DashboardOverview {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const days = daysIn(month);
  const whole = [212, 236, 228, 251, 247, 268];
  const sofar = Math.round((whole[whole.length - 1]! * day) / days);
  const months = [...whole, sofar].map((trips, i) => ({ month: shiftMonth(month, i - whole.length), trips, km: trips * 412 }));
  const changes = whole.slice(1).map((t, i) => ((t - whole[i]!) / whole[i]!) * 100);

  const laneTrips = [Math.round(sofar * 0.27), Math.round(sofar * 0.21), Math.round(sofar * 0.17)];
  const lanes = (
    [
      ["chennai", "madurai"],
      ["chennai", "coimbatore"],
      ["hosur", "chennai"],
    ] as [Place, Place][]
  ).map(([o, dst], i) => ({ route: `${title(o)} → ${title(dst)}`, origin: title(o), destination: title(dst), trips: laneTrips[i]!, sharePct: Math.round((laneTrips[i]! / sofar) * 100) }));

  const since = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const current = runningTotal(day, 108_800);
  const previous = runningTotal(daysIn(shiftMonth(month, -1)), 102_500);
  const monthToDate = Number(current[current.length - 1]);
  const previousSameDays = Number(previous[Math.min(day, previous.length) - 1]);
  const spentParts = [
    { label: "Diesel", amount: monthToDate * 0.38 },
    { label: "Tolls", amount: monthToDate * 0.09 },
    { label: "Driver bata", amount: monthToDate * 0.07 },
    { label: "Maintenance", amount: monthToDate * 0.05 },
    { label: "Other", amount: monthToDate * 0.04 },
  ];
  const spent = spentParts.reduce((s, p) => s + p.amount, 0);

  return {
    generatedAt: now.toISOString(),
    today,
    months,
    thisMonth: { month, trips: sofar, km: sofar * 412, elapsedDays: day, daysInMonth: days },
    averageChangePct: Math.round((changes.reduce((s, c) => s + c, 0) / changes.length) * 10) / 10,
    lanes,
    board: {
      counts: { in_transit: 19, waiting_loading: 6, waiting_unloading: 5, available: 9, no_driver: 3, maintenance: 2 },
      total: 44,
      rows: [
        { vehicleId: "demo-board-1", registrationNumber: "TN 52 BT 1904", status: "no_driver", place: "Chennai yard", since: since(20), trip: null, advance: null },
        { vehicleId: "demo-board-2", registrationNumber: "TN 23 BR 8810", status: "waiting_unloading", place: "Chennai", since: since(3), trip: { id: "demo-trip-8", code: "TRP-4817", origin: "Vellore", destination: "Chennai", tonnes: 23, capacityTonnes: 25 }, advance: { id: "demo-adv-1", code: "ADV-1290", amount: "8000.00", driverName: "G. Ramesh" } },
        { vehicleId: "demo-board-3", registrationNumber: "TN 41 CM 3318", status: "waiting_loading", place: "Hosur", since: since(6), trip: { id: "demo-trip-10", code: "TRP-4819", origin: "Hosur", destination: "Madurai", tonnes: 9, capacityTonnes: 25 }, advance: { id: "demo-adv-2", code: "ADV-1291", amount: "6500.00", driverName: "T. Saravanan" } },
        { vehicleId: "demo-board-4", registrationNumber: "TN 28 BK 4417", status: "in_transit", place: "Near Trichy", since: since(9), trip: { id: "demo-trip-1", code: "TRP-4810", origin: "Chennai", destination: "Madurai", tonnes: 24, capacityTonnes: 25 }, advance: null },
        { vehicleId: "demo-board-5", registrationNumber: "TN 66 AP 7002", status: "maintenance", place: "Workshop, Ambattur", since: since(30), trip: null, advance: null },
      ],
    },
    live: liveTrucks(now),
    finance: {
      month,
      monthToDate: money(monthToDate),
      previousSameDays: money(previousSameDays),
      previousMonth: shiftMonth(month, -1),
      previousMonthTotal: previous[previous.length - 1]!,
      projected: money((monthToDate / day) * days),
      changePct: Math.round(((monthToDate - previousSameDays) / previousSameDays) * 1000) / 10,
      pace: { current, previous },
      spent: { total: money(spent), kept: money(monthToDate - spent), categories: spentParts.map((p) => ({ label: p.label, amount: money(p.amount) })) },
      advances: { paidThisMonth: "186500.00", paidCount: 31, requestedCount: 4, requestedAmount: "26500.00" },
    },
  };
}

/** The four trip payment totals that go with the demo dashboard. */
export const DEMO_PAYMENTS: TripPaymentSummary = {
  unbilled: { trips: 64, amount: "2845600.00", withoutFreight: 0, received: "0.00" },
  billed: { trips: 118, amount: "5214300.00", withoutFreight: 0, received: "612000.00" },
  part_paid: { trips: 14, amount: "1180000.00", withoutFreight: 0, received: "612000.00" },
  overdue: { trips: 21, amount: "938400.00", withoutFreight: 0, received: "0.00" },
  paid: { trips: 221, amount: "9724000.00", withoutFreight: 0, received: "9724000.00" },
  clients: [],
};
