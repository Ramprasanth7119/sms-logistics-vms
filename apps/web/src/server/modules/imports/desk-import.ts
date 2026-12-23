import { DESK_IMPORT_DATASETS, type ImportDataset, type ImportRunRow, type ImportSheetPreview, moneyHeaderKeys, withoutMoney } from "@vms/contracts";
import type { AuthContext } from "../../core/context";
import { Errors } from "../../core/errors";
import { norm } from "./sheet-tools";

/**
 * What a Trip Desk login may do in the import wizard (docs/specs/feat-trip-desk-import.md):
 * bookings only, rows of its own clients only, no amounts, no new drivers, trucks or clients.
 * Removing `data.import` from the desk's permissions removes all of it.
 */

export const isDeskActor = (actor: AuthContext) => actor.scope === "desk";

/** A desk may only import the data types in DESK_IMPORT_DATASETS. */
export function assertDeskDataset(dataset: ImportDataset): void {
  if (!DESK_IMPORT_DATASETS.includes(dataset)) throw Errors.forbidden("Trip Desk logins can import bookings only.");
}

/** A consignor cell → the customer name the importer matches on (trimmed, one space, upper case). */
export const customerKey = (name: string) => name.trim().replace(/\s+/g, " ").toUpperCase();

/** Why a row may not be imported by this desk, or null. `byName`: customer key → id (every customer of the tenant). */
export function deskClientProblem(consignor: string, byName: Map<string, string>, actor: Pick<AuthContext, "customerIds">): string | null {
  const key = customerKey(consignor);
  if (!key) return "Client is empty: put the consignor on the row.";
  const id = byName.get(key);
  if (!id) return "Client not found: ask the office.";
  return actor.customerIds.includes(id) ? null : "Not one of your clients.";
}

/** The sheet preview a desk gets: money columns blanked, suggestion limited to bookings without money fields. */
export function deskSheetPreview(sheet: ImportSheetPreview): ImportSheetPreview {
  const money = moneyHeaderKeys();
  const hidden = new Set(sheet.columns.filter((c) => money.has(norm(c.header))).map((c) => c.index));
  const s = sheet.suggestion;
  const dataset = s.dataset && DESK_IMPORT_DATASETS.includes(s.dataset) ? s.dataset : null;
  return {
    ...sheet,
    columns: sheet.columns.map((c) => (hidden.has(c.index) ? { ...c, samples: [] } : c)),
    sample: sheet.sample.map((r) => ({ ...r, cells: r.cells.map((cell, i) => (hidden.has(i) ? "" : cell)) })),
    suggestion: dataset ? { ...s, dataset, mapping: withoutMoney(s.mapping) } : { dataset: null, score: 0, mapping: {} },
  };
}

/** The indexes of the columns a desk must not see (by header name). */
export function moneyColumns(headers: string[]): Set<number> {
  const money = moneyHeaderKeys();
  return new Set(headers.flatMap((h, i) => (money.has(norm(h)) ? [i] : [])));
}

/** A row message for a desk: no freight figures, and "ask the office" instead of "allow new records". */
export function deskMessage(message: string): string {
  return message.replace(/\s·\sfreight.*$/, "").replace(/:\sallow new records to add them/, ". Ask the office to add new drivers or trucks first.");
}

export const deskRow = (r: ImportRunRow): ImportRunRow => ({ ...r, message: deskMessage(r.message) });
