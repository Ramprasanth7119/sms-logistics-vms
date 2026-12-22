import type { Driver, MaintenanceRecord, Vehicle, VehicleDocument } from "./types";
import { DAY_MS } from "./generate";

export type DocStatus = "expired" | "due" | "valid";

export interface DocItem extends VehicleDocument {
  vehicleId: string;
  daysLeft: number;
  status: DocStatus;
}

export function daysUntil(dateIso: string, nowMs: number): number {
  return Math.floor((Date.parse(`${dateIso}T23:59:59+05:30`) - nowMs) / DAY_MS);
}

export function docStatus(daysLeft: number, warnDays: number): DocStatus {
  if (daysLeft < 0) return "expired";
  if (daysLeft <= warnDays) return "due";
  return "valid";
}

export function documentItems(vehicles: Vehicle[], nowMs: number, warnDays: number): DocItem[] {
  return vehicles
    .flatMap((v) =>
      v.documents.map((d) => {
        const daysLeft = daysUntil(d.expiresOn, nowMs);
        return { ...d, vehicleId: v.id, daysLeft, status: docStatus(daysLeft, warnDays) };
      }),
    )
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export function licenceItems(drivers: Driver[], nowMs: number, warnDays: number) {
  return drivers
    .map((d) => {
      const daysLeft = daysUntil(d.licenceExpiresOn, nowMs);
      return { driver: d, daysLeft, status: docStatus(daysLeft, warnDays) };
    })
    .filter((x) => x.status !== "valid");
}

export interface ServiceDue {
  vehicleId: string;
  kmLeft: number;
  status: "overdue" | "due" | "ok";
}

export function serviceDue(v: Vehicle): ServiceDue {
  const kmLeft = v.nextServiceKm - v.odometerKm;
  return { vehicleId: v.id, kmLeft, status: kmLeft <= 0 ? "overdue" : kmLeft <= 1_500 ? "due" : "ok" };
}

export interface MaintenanceSummary {
  vehicleId: string;
  totalCost: number;
  breakdowns: number;
  records: number;
}

export function maintenanceSummary(vehicles: Vehicle[], records: MaintenanceRecord[], sinceIso: string): MaintenanceSummary[] {
  return vehicles
    .map((v) => {
      const mine = records.filter((r) => r.vehicleId === v.id && r.on >= sinceIso);
      return {
        vehicleId: v.id,
        totalCost: mine.reduce((s, r) => s + r.cost, 0),
        breakdowns: mine.filter((r) => r.kind === "Breakdown").length,
        records: mine.length,
      };
    })
    .sort((a, b) => b.totalCost - a.totalCost);
}
