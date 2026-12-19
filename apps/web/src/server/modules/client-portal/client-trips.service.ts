import "server-only";
import {
  CLIENT_PAYMENT_LABELS,
  type ClientPaymentStatus,
  type ClientTripItem,
  type ClientTripsPage,
  type ClientTripsQuery,
} from "@vms/contracts";
import { addDays, DEFAULT_TIME_ZONE, zonedMidnight } from "@vms/domain";
import type { Document, Filter } from "mongodb";
import ExcelJS from "exceljs";
import { Errors } from "../../core/errors";
import { col, type Doc, sys } from "../../core/mongo";
import { likeRegex } from "../../core/query";

/**
 * The client portal's read model: one trip list for a customer login. Row access comes from the
 * scoped col("trips") (customer scope: only the login's customers, none when it has none). The only
 * unscoped reads (sys) are by id for ids that came out of those trips, and they project names: never
 * an amount. Payment status and due date come from the trip's own `billing` (trip-billing.ts), which a
 * VMS invoice keeps in step: Billed from issue (also while partly paid), Paid when paid in full,
 * cleared on cancel; a draft invoice leaves the trip Unbilled.
 */
const EXPORT_LIMIT = 5000;
const BILLED_OR_PAID = ["billed", "paid"];

type TripRow = Document & {
  _id: string;
  code: string;
  status: ClientTripItem["status"];
  plannedDepartureAt: Date | null;
  createdAt: Date;
  originName: string | null;
  destinationName: string | null;
  arrivedAt: Date | null;
  completedAt: Date | null;
  vehicleId: string | null;
  customerId: string | null;
  billing?: { status?: string | null; dueDate?: string | null } | null;
};

export class ClientTripsService {
  async list(q: ClientTripsQuery): Promise<ClientTripsPage> {
    const rows = await this.rows(q, q.limit + 1, q.cursor);
    const page = rows.slice(0, q.limit);
    return { items: await this.present(page), nextCursor: rows.length > q.limit ? page[page.length - 1]!._id : null };
  }

  async exportXlsx(q: Omit<ClientTripsQuery, "cursor" | "limit">): Promise<Response> {
    const items = await this.present(await this.rows(q, EXPORT_LIMIT));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("My trips");
    ws.columns = [
      { header: "Trip no", key: "tripNo", width: 16 },
      { header: "Date", key: "date", width: 12 },
      { header: "Customer", key: "customerName", width: 22 },
      { header: "Vehicle no", key: "vehicleNo", width: 16 },
      { header: "From", key: "from", width: 22 },
      { header: "To", key: "to", width: 22 },
      { header: "Status", key: "status", width: 12 },
      { header: "Reached", key: "reachedAt", width: 18 },
      { header: "Payment", key: "payment", width: 12 },
      { header: "Due date", key: "due", width: 12 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const t of items) {
      ws.addRow({
        tripNo: t.tripNo,
        date: t.date.slice(0, 10),
        customerName: t.customerName ?? "",
        vehicleNo: t.vehicleNo ?? "",
        from: t.from ?? "",
        to: t.to ?? "",
        status: t.status,
        reachedAt: t.reachedAt ?? "",
        payment: CLIENT_PAYMENT_LABELS[t.paymentStatus],
        due: t.paymentDueDate ?? "",
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    return new Response(new Uint8Array(buf as ArrayBuffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": 'attachment; filename="my-trips.xlsx"',
      },
    });
  }

  private async rows(q: Omit<ClientTripsQuery, "cursor" | "limit">, limit: number, cursor?: string): Promise<TripRow[]> {
    const filters: Filter<Doc>[] = [{ deletedAt: null }];
    if (q.status) filters.push({ status: q.status });
    if (q.search) filters.push({ code: likeRegex(q.search) });
    if (cursor) filters.push({ _id: { $lt: cursor } });
    if (q.from || q.to) {
      const range: Document = {};
      if (q.from) range.$gte = zonedMidnight(q.from, DEFAULT_TIME_ZONE);
      if (q.to) range.$lt = zonedMidnight(addDays(q.to, 1), DEFAULT_TIME_ZONE);
      if (q.from && q.to && q.to < q.from) throw Errors.validation([{ path: "to", message: "The end date is before the start date" }]);
      filters.push({ sortAt: range });
    }
    if (q.paymentStatus) filters.push(this.paymentFilter(q.paymentStatus));
    return (await col("trips")
      .find({ $and: filters }, { sort: { _id: -1 }, limit })
      .toArray()) as TripRow[];
  }

  /** Unbilled = no billing, null or "unbilled"; billed and paid as stored. */
  private paymentFilter(status: ClientPaymentStatus): Filter<Doc> {
    if (status === "unbilled") return { "billing.status": { $nin: BILLED_OR_PAID } };
    return { "billing.status": status };
  }

  private async present(rows: TripRow[]): Promise<ClientTripItem[]> {
    if (!rows.length) return [];
    const ids = (pick: (r: TripRow) => string | null) => [...new Set(rows.map(pick).filter((v): v is string => !!v))];
    const [vehicles, customers] = await Promise.all([
      sys("vehicles").find({ _id: { $in: ids((r) => r.vehicleId) } }, { projection: { registrationNumber: 1 } }).toArray(),
      sys("customers").find({ _id: { $in: ids((r) => r.customerId) } }, { projection: { name: 1 } }).toArray(),
    ]);
    const reg = new Map(vehicles.map((v) => [v._id as string, v.registrationNumber as string]));
    const name = new Map(customers.map((c) => [c._id as string, c.name as string]));
    return rows.map((r) => {
      const stored = r.billing?.status;
      const paymentStatus: ClientPaymentStatus = stored === "paid" || stored === "billed" ? stored : "unbilled";
      return {
        id: r._id,
        tripNo: r.code,
        date: (r.plannedDepartureAt ?? r.createdAt).toISOString(),
        customerName: r.customerId ? (name.get(r.customerId) ?? null) : null,
        vehicleNo: r.vehicleId ? (reg.get(r.vehicleId) ?? null) : null,
        from: r.originName ?? null,
        to: r.destinationName ?? null,
        status: r.status,
        reachedAt: (r.arrivedAt ?? r.completedAt)?.toISOString() ?? null,
        paymentStatus,
        paymentDueDate: paymentStatus === "billed" ? (r.billing?.dueDate ?? null) : null,
      };
    });
  }
}

export const clientTripsService = new ClientTripsService();
