import "server-only";
import type { ReportColumn, ReportQuery } from "@vms/contracts";
import { sumDecimals } from "@vms/domain";
import type { Filter } from "mongodb";
import { col, type Doc } from "@/server/core/mongo";
import { idsOf, lookup } from "./shared";

/**
 * Combined fuel and toll reports: every statement line of the period across all bunks / plazas,
 * grouped per vehicle and per card with totals. Lines whose card was not tied to a vehicle are
 * listed apart at the end, so the report always adds up to what was entered. Money and litres
 * are exact decimal strings.
 */

type Row = Record<string, string | number | null>;
interface Built {
  columns: ReportColumn[];
  rows: Row[];
  totals?: Row | null;
  links?: (string | null)[];
}
const column = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });
const UNTIED = "Not tied to a vehicle";

export async function buildCardReport(kind: "fuel" | "toll", q: ReportQuery, from: string, to: string, limit: number): Promise<Built> {
  const filter: Filter<Doc> = { kind, date: { $gte: from, $lte: to } };
  if (q.vendorId) filter.vendorId = q.vendorId;
  if (q.vehicleId) filter.vehicleId = q.vehicleId;
  const lines = await col("card_statement_lines")
    .find(filter, { sort: { date: 1, _id: 1 }, limit: limit + 1 })
    .toArray();
  const vehicles = await lookup("vehicles", idsOf(lines, "vehicleId"), { registrationNumber: 1 });
  const regOf = (l: Doc) => (l.vehicleId && vehicles.has(String(l.vehicleId)) ? String(vehicles.get(String(l.vehicleId))!.registrationNumber) : UNTIED);
  const fuel = kind === "fuel";

  const rows: Row[] = [];
  const links: (string | null)[] = [];
  const sum = (ls: Doc[], f: string) => sumDecimals(ls.map((l) => (l[f] as string | null) ?? null));
  const totalsOf = (ls: Doc[]): Row => ({ ...(fuel ? { litres: sum(ls, "litres") } : {}), amount: sum(ls, "amount") });
  const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

  const regs = [...new Set(lines.map(regOf))].sort((a, b) => (a === UNTIED ? 1 : b === UNTIED ? -1 : a.localeCompare(b)));
  for (const reg of regs) {
    const mine = lines.filter((l) => regOf(l) === reg);
    const vid = mine[0]?.vehicleId ? String(mine[0].vehicleId) : null;
    rows.push({ _kind: "group", label: reg, card: null, place: count(mine.length), reference: null, ...totalsOf(mine) });
    links.push(reg !== UNTIED && vid ? `/vehicles/view?id=${vid}&tab=${fuel ? "fuel" : "finance"}` : null);
    for (const number of [...new Set(mine.map((l) => String(l.cardNumber)))].sort()) {
      const ofCard = mine.filter((l) => l.cardNumber === number);
      rows.push({ _kind: "group", label: `Card ${number}`, card: number, place: count(ofCard.length), reference: null, ...totalsOf(ofCard) });
      links.push(null);
      for (const l of ofCard) {
        rows.push({ label: String(l.date), card: number, place: String(l.station), reference: (l.reference as string | null) ?? null, ...(fuel ? { litres: String(l.litres) } : {}), amount: String(l.amount) });
        links.push(null);
      }
    }
  }
  const lineRows = lines.slice(0, limit);
  return {
    columns: [
      column("label", "Vehicle / card / date"),
      column("card", "Card"),
      column("place", fuel ? "Bunk" : "Toll plaza"),
      ...(fuel ? [column("litres", "Litres", "number")] : []),
      column("amount", "Amount", "money"),
      column("reference", fuel ? "Bill no." : "Reference"),
    ],
    rows,
    totals: totalsOf(lineRows),
    links,
  };
}
