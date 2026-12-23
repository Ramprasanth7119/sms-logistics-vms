// "Download Excel" for each list: trips, vehicles, drivers, advances, invoices, fuel, toll (and
// other expense entries) and customers. Each export takes the list's own filters and permission;
// see list-export.ts.
import "server-only";
import {
  ADVANCE_TYPE_LABELS,
  TRIP_PAYMENT_LABELS,
  UNBILLED_REASON_LABELS,
  advanceListQuery,
  entryListQuery,
  fuelListQuery,
  INDENT_TYPE_LABELS,
  invoiceListQuery,
  listQuery,
  tripListQuery,
  vehicleListQuery,
  driverListQuery,
  type AdvanceItem,
  type EntryItem,
  type FuelTransactionItem,
  type InvoiceItem,
  type TripListItem,
  type VehicleListItem,
  type DriverListItem,
} from "@vms/contracts";
import { advancesService } from "../advances/advances.service";
import { driversService } from "../fleet/drivers.service";
import { vehiclesService } from "../fleet/vehicles.service";
import { billingService } from "../finance/billing.service";
import { financeService } from "../finance/finance.service";
import { fuelService } from "../fuel/fuel.service";
import { driverScoreService } from "../reports/driver-score.service";
import { type DriverScoreQuery, type DriverScoreRow, driverScoreQuery, explainScore } from "@/lib/driver-score";
import { customersService, type CustomerListItem } from "../master-data/customers.service";
import { tripsService } from "../trips/trips.service";
import { registerListExport } from "./list-export";
import { label } from "./sheet";

const NO_PAGING = { cursor: true, limit: true } as const;

registerListExport<TripListItem, Parameters<typeof tripsService.list>[1]>({
  path: "/trips/export",
  permission: "trip.read",
  query: tripListQuery.omit(NO_PAGING),
  name: "trips",
  title: "Trips",
  fetchPage: (auth, q) => tripsService.list(auth, q),
  columns: [
    { header: "Trip", value: (t) => t.code },
    { header: "LR number", value: (t) => t.lrNumber },
    { header: "LR copy", value: (t) => (t.hasLrCopy ? "Yes" : "No") },
    { header: "Status", value: (t) => label(t.status) },
    { header: "Vendor", value: (t) => t.vendor.name, width: 20 },
    { header: "Customer", value: (t) => t.customer?.name, width: 24 },
    { header: "Indent type", value: (t) => INDENT_TYPE_LABELS[t.indentType] },
    { header: "3PL", value: (t) => (t.thirdParty ? "Yes" : "No") },
    { header: "Vehicle", value: (t) => t.vehicle?.registrationNumber },
    { header: "Driver", value: (t) => t.driver?.name, width: 20 },
    { header: "From", value: (t) => t.origin.name, width: 24 },
    { header: "To", value: (t) => t.destination.name, width: 24 },
    { header: "Stops", type: "number", value: (t) => t.stopCount },
    { header: "Planned departure", type: "datetime", value: (t) => t.plannedDepartureAt, width: 18 },
    { header: "Expected arrival", type: "datetime", value: (t) => t.expectedArrivalAt, width: 18 },
    { header: "Started", type: "datetime", value: (t) => t.startedAt, width: 18 },
    { header: "Arrived", type: "datetime", value: (t) => t.arrivedAt, width: 18 },
    { header: "Completed", type: "datetime", value: (t) => t.completedAt, width: 18 },
    { header: "Delay (min)", type: "number", value: (t) => t.delayMinutes },
    { header: "Estimated km", type: "number", value: (t) => t.estimatedDistanceKm },
    { header: "Actual km", type: "number", value: (t) => t.actualDistanceKm },
    { header: "Income", type: "money", value: (t) => t.incomeAmount },
    { header: "Payment status", value: (t) => (t.status === "completed" && t.billing ? TRIP_PAYMENT_LABELS[t.billing.status] : null) },
    { header: "Amount received", type: "money", value: (t) => t.billing?.receivedAmount },
    { header: "Unbilled reason", value: (t) => (t.billing?.unbilledReason ? UNBILLED_REASON_LABELS[t.billing.unbilledReason] : null), width: 22 },
    { header: "Bill date", type: "date", value: (t) => t.billing?.billDate },
    { header: "Invoice no.", value: (t) => t.billing?.invoiceNumber, width: 18 },
    { header: "Due date", type: "date", value: (t) => t.billing?.dueDate },
    { header: "Days left", type: "number", value: (t) => t.billing?.daysLeft },
    { header: "Paid date", type: "date", value: (t) => t.billing?.paidDate },
    { header: "Open alerts", type: "number", value: (t) => t.openAlerts },
  ],
});

registerListExport<VehicleListItem, Parameters<typeof vehiclesService.list>[0]>({
  path: "/vehicles/export",
  permission: "vehicle.read",
  query: vehicleListQuery.omit(NO_PAGING),
  name: "vehicles",
  title: "Vehicles",
  fetchPage: (_auth, q) => vehiclesService.list(q),
  columns: [
    { header: "Registration", value: (v) => v.registrationNumber },
    { header: "Type", value: (v) => label(v.vehicleType) },
    { header: "Make", value: (v) => v.make },
    { header: "Model", value: (v) => v.model },
    { header: "Vendor", value: (v) => v.vendor.name, width: 20 },
    { header: "Branch", value: (v) => v.branch?.name },
    { header: "Default driver", value: (v) => v.driver?.name, width: 20 },
    { header: "Status", value: (v) => label(v.displayStatus) },
    { header: "Lifecycle", value: (v) => label(v.lifecycleStatus) },
    { header: "Odometer (km)", type: "number", value: (v) => v.odometerKm },
    { header: "GPS", type: "bool", value: (v) => v.hasGps },
    { header: "Fuel sensor", type: "bool", value: (v) => v.hasFuelSensor },
    { header: "Documents expired", type: "number", value: (v) => v.documentAlerts.expired },
    { header: "Documents expiring soon", type: "number", value: (v) => v.documentAlerts.expiringSoon },
    { header: "Documents missing", type: "number", value: (v) => v.documentAlerts.missing },
    { header: "Current trip", value: (v) => v.currentTrip?.code },
  ],
});

registerListExport<DriverListItem, Parameters<typeof driversService.list>[0]>({
  path: "/drivers/export",
  permission: "driver.read",
  query: driverListQuery.omit(NO_PAGING),
  name: "drivers",
  title: "Drivers",
  fetchPage: (_auth, q) => driversService.list(q),
  columns: [
    { header: "Code", value: (d) => d.code },
    { header: "Name", value: (d) => d.name, width: 22 },
    { header: "Phone", type: "text", value: (d) => d.phone },
    { header: "Vendor", value: (d) => d.vendor.name, width: 20 },
    { header: "Branch", value: (d) => d.branch?.name },
    { header: "Status", value: (d) => label(d.status) },
    { header: "Licence number", value: (d) => d.licenseNumber, width: 18 },
    { header: "Licence expiry", type: "date", value: (d) => d.licenseExpiry },
    { header: "Licence status", value: (d) => label(d.licenseStatus) },
    { header: "Vehicle", value: (d) => d.vehicle?.registrationNumber },
    { header: "App access", type: "bool", value: (d) => d.hasAppAccess },
    { header: "Performance score", type: "number", value: (d) => d.performanceScore },
  ],
});

registerListExport<AdvanceItem, Parameters<typeof advancesService.list>[1]>({
  path: "/advances/export",
  permission: "advance.read",
  query: advanceListQuery.omit(NO_PAGING),
  name: "advances",
  title: "Advances",
  fetchPage: (auth, q) => advancesService.list(auth, q),
  columns: [
    { header: "Code", value: (a) => a.code },
    { header: "Request date", type: "date", value: (a) => a.requestDate },
    { header: "Status", value: (a) => label(a.status) },
    { header: "Type", value: (a) => ADVANCE_TYPE_LABELS[a.type] ?? label(a.type), width: 20 },
    { header: "Amount", type: "money", value: (a) => a.amount },
    { header: "Driver", value: (a) => a.driver?.name, width: 20 },
    { header: "Payee", value: (a) => a.payeeName, width: 20 },
    { header: "Vehicle", value: (a) => a.vehicle?.registrationNumber },
    { header: "Trip", value: (a) => a.trip?.code },
    { header: "Paid on", type: "date", value: (a) => a.paidOn },
    { header: "Payment mode", value: (a) => label(a.paymentMode) },
    { header: "Payment reference", value: (a) => a.paymentReference, width: 20 },
    { header: "Outstanding", type: "money", value: (a) => a.balance?.outstanding },
    { header: "Narration", value: (a) => a.narration, width: 32 },
  ],
});

registerListExport<InvoiceItem, Parameters<typeof billingService.listInvoices>[0]>({
  path: "/finance/invoices/export",
  permission: "finance.read",
  query: invoiceListQuery.omit(NO_PAGING),
  name: "invoices",
  title: "Invoices",
  fetchPage: (_auth, q) => billingService.listInvoices(q),
  columns: [
    { header: "Invoice", value: (i) => i.number ?? "Draft" },
    { header: "Customer", value: (i) => i.customer.name, width: 26 },
    { header: "GSTIN", value: (i) => i.customer.gstin, width: 18 },
    { header: "Invoice date", type: "date", value: (i) => i.invoiceDate },
    { header: "Due date", type: "date", value: (i) => i.dueDate },
    { header: "Status", value: (i) => label(i.status) },
    { header: "Taxable", type: "money", value: (i) => i.taxable },
    { header: "CGST", type: "money", value: (i) => i.cgst },
    { header: "SGST", type: "money", value: (i) => i.sgst },
    { header: "IGST", type: "money", value: (i) => i.igst },
    { header: "Total", type: "money", value: (i) => i.total },
    { header: "Paid", type: "money", value: (i) => i.paid },
    { header: "Balance", type: "money", value: (i) => i.balance },
    { header: "Overdue days", type: "number", value: (i) => i.overdueDays },
  ],
});

registerListExport<FuelTransactionItem, Parameters<typeof fuelService.list>[1]>({
  path: "/fuel/transactions/export",
  permission: "fuel.read",
  query: fuelListQuery.omit(NO_PAGING),
  name: "fuel",
  title: "Fuel",
  fetchPage: (auth, q) => fuelService.list(auth, q),
  columns: [
    { header: "Filled at", type: "datetime", value: (f) => f.filledAt, width: 18 },
    { header: "Vehicle", value: (f) => f.vehicle.registrationNumber },
    { header: "Vendor", value: (f) => f.vendor.name, width: 20 },
    { header: "Driver", value: (f) => f.driver?.name, width: 20 },
    { header: "Trip", value: (f) => f.tripCode },
    { header: "Litres", type: "number", value: (f) => f.litres },
    { header: "Price per litre", type: "money", value: (f) => f.pricePerLitre },
    { header: "Total cost", type: "money", value: (f) => f.totalCost },
    { header: "Fuel type", value: (f) => label(f.fuelType) },
    { header: "Station", value: (f) => f.stationName, width: 22 },
    { header: "Odometer (km)", type: "number", value: (f) => f.odometerKm },
    { header: "Full tank", type: "bool", value: (f) => f.fullTank },
    { header: "Payment mode", value: (f) => label(f.paymentMode) },
    { header: "Bill number", value: (f) => f.billNumber },
    { header: "Source", value: (f) => label(f.source) },
    { header: "Status", value: (f) => label(f.status) },
    { header: "Flags", value: (f) => f.flags.map(label).join(", "), width: 24 },
  ],
});

// Toll has no list of its own: tolls are expense entries in the Toll / FASTag category, shown on the
// Toll tab of Fuel & toll. That tab exports this list with its category filter.
registerListExport<EntryItem, Parameters<typeof financeService.list>[0]>({
  path: "/finance/entries/export",
  permission: "finance.read",
  query: entryListQuery.omit(NO_PAGING),
  name: "entries",
  title: "Entries",
  fetchPage: (_auth, q) => financeService.list(q),
  columns: [
    { header: "Date", type: "date", value: (e) => e.entryDate },
    { header: "Kind", value: (e) => label(e.kind) },
    { header: "Category", value: (e) => e.category.name, width: 20 },
    { header: "Vendor", value: (e) => e.vendor.name, width: 20 },
    { header: "Vehicle", value: (e) => e.vehicle?.registrationNumber },
    { header: "Trip", value: (e) => e.trip?.code },
    { header: "Amount", type: "money", value: (e) => e.amount },
    { header: "Tax", type: "money", value: (e) => e.taxAmount },
    { header: "Total", type: "money", value: (e) => e.total },
    { header: "Reference", value: (e) => e.reference, width: 20 },
    { header: "Description", value: (e) => e.description, width: 32 },
    { header: "Status", value: (e) => label(e.status) },
    { header: "Source", value: (e) => label(e.source) },
  ],
});

registerListExport<CustomerListItem, Parameters<typeof customersService.list>[0]>({
  path: "/customers/export",
  permission: "customer.read",
  query: listQuery.omit(NO_PAGING),
  name: "customers",
  title: "Customers",
  fetchPage: (_auth, q) => customersService.list(q),
  columns: [
    { header: "Code", value: (c) => c.code },
    { header: "Name", value: (c) => c.name, width: 28 },
    { header: "City", value: (c) => c.city },
    { header: "GSTIN", value: (c) => c.gstin, width: 18 },
    { header: "Status", value: (c) => label(c.status) },
    { header: "Sites", type: "number", value: (c) => c.sites },
  ],
});

// The whole sheet is one page: one row per driver.
registerListExport<DriverScoreRow, DriverScoreQuery & { cursor?: string; limit: number }>({
  path: "/driver-scores/export",
  permission: ["driver.read", "report.read"],
  denySelf: true,
  query: driverScoreQuery,
  name: "driver-scores",
  title: "Driver scores",
  fetchPage: async (_auth, { period, date }) => ({ items: (await driverScoreService.sheet({ period, date })).rows, nextCursor: null }),
  columns: [
    { header: "Driver", width: 24, value: (r) => r.name },
    { header: "Driver ID", value: (r) => r.code },
    { header: "Vendor", width: 20, value: (r) => r.vendorName },
    { header: "Score (0-100)", type: "number", value: (r) => r.score ?? "—" },
    { header: "Trips", type: "number", value: (r) => r.trips },
    { header: "On time %", type: "number", value: (r) => r.onTimePct ?? "—" },
    { header: "Distance (km)", type: "number", value: (r) => r.km },
    { header: "Overspeed", type: "number", value: (r) => r.overspeed ?? "—" },
    { header: "Harsh braking", type: "number", value: (r) => r.harshBraking ?? "—" },
    { header: "Idle (min)", type: "number", value: (r) => r.idleMinutes ?? "—" },
    { header: "Mileage (km/l)", type: "number", value: (r) => r.kmPerLitre ?? "—" },
    { header: "Days worked", type: "number", value: (r) => r.daysWorked },
    { header: "How the score was worked out", width: 120, value: (r) => explainScore(r.parts) },
  ],
});
