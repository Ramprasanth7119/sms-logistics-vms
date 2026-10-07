"use client";

import Link from "next/link";
import { Progress } from "@/components/ui/progress";
import { ArrowRight, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

const statusCls: Record<string,string> = {
  "In Transit":       "status-on-trip",
  "Near Destination": "status-idle",
  "Delivered":        "status-delivered",
  "Scheduled":        "status-scheduled",
  "Delayed":          "status-delayed",
};

export function ActiveTripsTable({ trips }: { trips: any[] }) {
  return (
    <div className="app-card p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="font-semibold app-text">Active Trips</h3>
          <p className="text-xs app-text-muted mt-0.5">Real-time status</p>
        </div>
        <Link href="/legacy/trips" className="text-xs text-blue-500 hover:text-blue-400 flex items-center gap-1">
          View all <ArrowRight className="w-3 h-3" />
        </Link>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="app-table-border border-b">
              {["LR / Vehicle","Route","Progress","ETA","Status"].map(h=>(
                <th key={h} className="text-left py-2 pr-3 text-xs font-medium app-text-faint whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y app-table-border">
            {trips.map(trip=>(
              <tr key={trip.id} className="app-table-row transition-colors">
                <td className="py-3 pr-3">
                  <p className="text-xs font-medium app-text">{trip.lrNumber}</p>
                  <p className="text-xs app-text-faint">{trip.vehicle}</p>
                </td>
                <td className="py-3 pr-3">
                  <div className="flex items-center gap-1 text-xs app-text-2">
                    <span className="truncate max-w-[60px]">{trip.origin}</span>
                    <ArrowRight className="w-3 h-3 app-text-faint shrink-0" />
                    <span className="truncate max-w-[60px]">{trip.destination}</span>
                  </div>
                  <p className="text-xs app-text-faint mt-0.5">{trip.remaining} left</p>
                </td>
                <td className="py-3 pr-3 w-28">
                  <Progress value={trip.progress} className="h-1.5" />
                  <p className="text-xs app-text-faint mt-0.5">{trip.progress}%</p>
                </td>
                <td className="py-3 pr-3">
                  <p className="text-xs font-medium app-text">{trip.eta}</p>
                  <p className="text-xs app-text-faint">{trip.departure} dep</p>
                </td>
                <td className="py-3">
                  <div className="flex items-center gap-1.5">
                    <span className={cn("text-xs px-2 py-0.5 rounded-full border whitespace-nowrap", statusCls[trip.status] || "status-scheduled")}>
                      {trip.status}
                    </span>
                    {trip.alerts > 0 && <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
