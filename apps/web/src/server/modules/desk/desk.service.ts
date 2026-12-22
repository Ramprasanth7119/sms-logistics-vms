import "server-only";
import { type DeskVehicleItem, type DeskVehiclesQuery, INDENT_TYPE_LABELS, TRIP_PAYMENT_LABELS, TRIP_STATUS_LABELS, type TripListItem, type TripListQuery } from "@vms/contracts";
import ExcelJS from "exceljs";
import type { AuthContext } from "../../core/context";
import { col, sys } from "../../core/mongo";
import { dateCell, dateTimeCell } from "../exports/sheet";
import { tripsService } from "../trips/trips.service";

/**
 * What only a Trip Desk needs. Trucks are read through the scoped collections (a desk reads the
 * tenant's fleet), but "busy" comes from every trip of the tenant, also those hidden from the desk,
 * and the answer never says which trip.
 */
const EXPORT_LIMIT = 5000;
const PAGE = 200;
const BUSY_STATUSES = ["assigned", "dispatched", "running", "arrived"];

export class DeskService {
  async vehicles(q: DeskVehiclesQuery): Promise<DeskVehicleItem[]> {
    const vehicles = await col("vehicles").find({ deletedAt: null, lifecycleStatus: "active", operationalStatus: { $ne: "maintenance" } }, { sort: { registrationNumber: 1 } }).toArray();
    if (!vehicles.length) return [];
    const ids = vehicles.map((v) => String(v._id));
    const tenantId = vehicles[0]!.tenantId as string;
    const taken = await sys("trips").distinct("vehicleId", {
      tenantId,
      deletedAt: null,
      vehicleId: { $in: ids },
      ...(q.tripId ? { _id: { $ne: q.tripId } } : {}),
      $or: [{ status: { $in: BUSY_STATUSES } }, { status: "on_hold", heldFromStatus: { $in: BUSY_STATUSES } }],
    });
    const busy = new Set(taken.map(String));
    const assignments = await col("vehicle_driver_assignments").find({ vehicleId: { $in: ids }, endsAt: null }, { projection: { vehicleId: 1, driverId: 1 } }).toArray();
    const driverIds = [...new Set(assignments.map((a) => String(a.driverId)))];
    const drivers = driverIds.length ? await col("drivers").find({ _id: { $in: driverIds } }, { projection: { name: 1 } }).toArray() : [];
    const nameOf = new Map(drivers.map((d) => [String(d._id), String(d.name)]));
    const driverOf = new Map(assignments.map((a) => [String(a.vehicleId), String(a.driverId)]));
    return vehicles.map((v) => {
      const driverId = driverOf.get(String(v._id)) ?? null;
      return {
        id: String(v._id),
        registrationNumber: String(v.registrationNumber),
        vehicleType: String(v.vehicleType ?? ""),
        ownerId: String(v.vendorId),
        defaultDriverId: driverId && nameOf.has(driverId) ? driverId : null,
        defaultDriverName: driverId ? (nameOf.get(driverId) ?? null) : null,
        busy: busy.has(String(v._id)),
      };
    });
  }

  async exportXlsx(actor: AuthContext, q: TripListQuery): Promise<Response> {
    const items: TripListItem[] = [];
    let cursor: string | undefined = q.cursor;
    while (items.length < EXPORT_LIMIT) {
      const page = await tripsService.list(actor, { ...q, cursor, limit: Math.min(PAGE, EXPORT_LIMIT - items.length) });
      items.push(...page.items);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Trips");
    ws.columns = [
      { header: "Trip no", key: "code", width: 18 },
      { header: "Date", key: "date", width: 12, style: { numFmt: "dd-mm-yyyy" } },
      { header: "Client", key: "client", width: 22 },
      { header: "Type", key: "type", width: 12 },
      { header: "LR no", key: "lr", width: 16 },
      { header: "Vehicle no", key: "vehicle", width: 16 },
      { header: "Driver", key: "driver", width: 20 },
      { header: "From", key: "from", width: 22 },
      { header: "To", key: "to", width: 22 },
      { header: "Status", key: "status", width: 12 },
      { header: "Reached", key: "reached", width: 18, style: { numFmt: "dd-mm-yyyy hh:mm" } },
      { header: "Payment status", key: "payment", width: 14 },
      { header: "Due date", key: "due", width: 12, style: { numFmt: "dd-mm-yyyy" } },
    ];
    ws.getRow(1).font = { bold: true };
    for (const t of items) {
      ws.addRow({
        code: t.code,
        date: dateTimeCell(t.plannedDepartureAt ?? t.startedAt),
        client: t.customer?.name ?? "",
        type: INDENT_TYPE_LABELS[t.indentType],
        lr: t.lrNumber ?? "",
        vehicle: t.vehicle?.registrationNumber ?? "",
        driver: t.driver?.name ?? "",
        from: t.origin.name,
        to: t.destination.name,
        status: TRIP_STATUS_LABELS[t.status],
        reached: dateTimeCell(t.arrivedAt ?? t.completedAt),
        payment: t.status === "completed" ? (TRIP_PAYMENT_LABELS[t.billing?.status ?? "unbilled"]) : "",
        due: t.billing?.status === "billed" || t.billing?.status === "part_paid" ? dateCell(t.billing.dueDate) : null,
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    return new Response(new Uint8Array(buf as ArrayBuffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": 'attachment; filename="trips.xlsx"',
      },
    });
  }
}

export const deskService = new DeskService();
