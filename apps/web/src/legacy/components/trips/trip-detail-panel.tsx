"use client";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { X, MapPin, Truck, Clock, CheckCircle2, Circle, Navigation, AlertTriangle, Phone, IndianRupee, Package, FileText } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface TripDetailPanelProps {
  trip: any;
  onClose: () => void;
}

const milestoneStatusConfig = {
  completed: { color: "text-emerald-400", bg: "bg-emerald-500/20", line: "bg-emerald-500", icon: CheckCircle2 },
  "in-progress": { color: "text-blue-400", bg: "bg-blue-500/20", line: "bg-blue-500", icon: Navigation },
  pending: { color: "text-slate-500", bg: "bg-slate-700/50", line: "bg-slate-700", icon: Circle },
};

export function TripDetailPanel({ trip, onClose }: TripDetailPanelProps) {
  const [elapsed, setElapsed] = useState("");

  useEffect(() => {
    const calc = () => {
      const dep = new Date(trip.departureTime);
      const now = new Date();
      const diff = Math.max(0, now.getTime() - dep.getTime());
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      setElapsed(`${h}h ${m}m`);
    };
    calc();
    const interval = setInterval(calc, 60000);
    return () => clearInterval(interval);
  }, [trip]);

  const isNearDest = trip.status === "Near Destination";
  const isDelivered = trip.status === "Delivered";

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-4 border-b border-slate-700/50 flex items-start justify-between">
        <div>
          <p className="text-xs text-slate-500 mb-0.5">{trip.lrNumber}</p>
          <h3 className="font-semibold text-white">{trip.origin.name}</h3>
          <div className="flex items-center gap-1 text-xs text-slate-400 mt-0.5">
            <span>→</span>
            <span>{trip.destination.name}</span>
          </div>
        </div>
        <button onClick={onClose} className="text-slate-500 hover:text-slate-300 p-1">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Near Destination Alert */}
        {isNearDest && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-amber-500/15 border border-amber-500/40 rounded-xl p-3"
          >
            <div className="flex items-center gap-2 mb-1">
              <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
              <p className="text-sm font-semibold text-amber-300">APPROACHING DESTINATION</p>
            </div>
            <p className="text-xs text-amber-400/80">Vehicle is {trip.remainingDistance} km away. Estimated arrival in ~30 minutes.</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div className="bg-amber-500/10 rounded-lg p-2 text-center">
                <p className="text-lg font-bold text-amber-300">{trip.remainingDistance} km</p>
                <p className="text-xs text-amber-500">Remaining</p>
              </div>
              <div className="bg-amber-500/10 rounded-lg p-2 text-center">
                <p className="text-lg font-bold text-amber-300">~30 min</p>
                <p className="text-xs text-amber-500">ETA</p>
              </div>
            </div>
          </motion.div>
        )}

        {/* Delivered Alert */}
        {isDelivered && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-emerald-500/15 border border-emerald-500/40 rounded-xl p-3"
          >
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <p className="text-sm font-semibold text-emerald-300">DELIVERY COMPLETED</p>
            </div>
            <p className="text-xs text-emerald-400/80">
              Arrived at {trip.destination.name} at{" "}
              {trip.actualArrival
                ? new Date(trip.actualArrival).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
                : "—"}
            </p>
          </motion.div>
        )}

        {/* Progress */}
        <div className="bg-slate-800/50 rounded-xl p-3">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-medium text-slate-300">Trip Progress</p>
            <span className="text-sm font-bold text-white">{trip.progress}%</span>
          </div>
          <Progress value={trip.progress} className="h-2 mb-2" />
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div>
              <p className="font-semibold text-white">{trip.coveredDistance} km</p>
              <p className="text-slate-500">Covered</p>
            </div>
            <div>
              <p className="font-semibold text-white">{trip.distance} km</p>
              <p className="text-slate-500">Total</p>
            </div>
            <div>
              <p className="font-semibold text-amber-400">{trip.remainingDistance} km</p>
              <p className="text-slate-500">Remaining</p>
            </div>
          </div>
        </div>

        {/* Vehicle & Driver */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-800/50 rounded-xl p-3">
            <div className="flex items-center gap-2 mb-2">
              <Truck className="w-3.5 h-3.5 text-blue-400" />
              <p className="text-xs text-slate-400">Vehicle</p>
            </div>
            <p className="text-sm font-semibold text-white">{trip.vehicleReg}</p>
            <div className="flex items-center gap-1.5 mt-1">
              <div className={cn("w-1.5 h-1.5 rounded-full", trip.speed > 0 ? "bg-green-400 animate-pulse" : "bg-slate-500")} />
              <p className="text-xs text-slate-400">{trip.speed > 0 ? `${trip.speed} km/h` : "Stationary"}</p>
            </div>
          </div>
          <div className="bg-slate-800/50 rounded-xl p-3">
            <div className="flex items-center gap-2 mb-2">
              <Phone className="w-3.5 h-3.5 text-violet-400" />
              <p className="text-xs text-slate-400">Driver</p>
            </div>
            <p className="text-sm font-semibold text-white">{trip.driverName}</p>
            <p className="text-xs text-slate-500 mt-1">Elapsed: {elapsed}</p>
          </div>
        </div>

        {/* Timestamps */}
        <div className="bg-slate-800/50 rounded-xl p-3">
          <p className="text-xs font-medium text-slate-400 mb-2">Schedule</p>
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Departure</span>
              <span className="text-slate-200 font-medium">
                {new Date(trip.departureTime).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
              </span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">ETA</span>
              <span className={cn("font-medium", isNearDest ? "text-amber-300" : "text-slate-200")}>
                {new Date(trip.estimatedArrival).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
              </span>
            </div>
            {trip.actualArrival && (
              <div className="flex justify-between text-xs">
                <span className="text-slate-500">Actual Arrival</span>
                <span className="text-emerald-400 font-medium">
                  {new Date(trip.actualArrival).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Milestones */}
        <div>
          <p className="text-xs font-medium text-slate-400 mb-3">Route Milestones</p>
          <div className="space-y-0">
            {trip.milestones.map((m: any, i: number) => {
              const config = milestoneStatusConfig[m.status as keyof typeof milestoneStatusConfig];
              const MIcon = config.icon;
              const isLast = i === trip.milestones.length - 1;
              return (
                <div key={i} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <div className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0", config.bg)}>
                      <MIcon className={cn("w-3.5 h-3.5", config.color)} />
                    </div>
                    {!isLast && <div className={cn("w-0.5 flex-1 my-1", config.line)} />}
                  </div>
                  <div className={cn("pb-4 flex-1", isLast && "pb-0")}>
                    <div className="flex justify-between items-start">
                      <p className={cn("text-xs font-medium", config.color)}>{m.name}</p>
                      <p className="text-xs text-slate-500">{m.time}</p>
                    </div>
                    {m.status === "in-progress" && (
                      <p className="text-xs text-blue-400 mt-0.5">Currently here</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Cargo & Finance */}
        <div className="bg-slate-800/50 rounded-xl p-3 space-y-2">
          <p className="text-xs font-medium text-slate-400">Cargo & Finance</p>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <p className="text-slate-500">Cargo</p>
              <p className="text-slate-200 font-medium">{trip.cargo}</p>
            </div>
            <div>
              <p className="text-slate-500">Weight</p>
              <p className="text-slate-200 font-medium">{(trip.weight / 1000).toFixed(1)} Ton</p>
            </div>
            <div>
              <p className="text-slate-500">Freight</p>
              <p className="text-emerald-400 font-medium">₹{trip.freightAmount.toLocaleString("en-IN")}</p>
            </div>
            <div>
              <p className="text-slate-500">GST</p>
              <p className="text-slate-200 font-medium">₹{trip.gstAmount.toLocaleString("en-IN")}</p>
            </div>
            <div>
              <p className="text-slate-500">Toll</p>
              <p className="text-slate-200 font-medium">₹{trip.tollExpenses.toLocaleString("en-IN")}</p>
            </div>
            <div>
              <p className="text-slate-500">Fuel</p>
              <p className="text-slate-200 font-medium">₹{trip.fuelExpenses.toLocaleString("en-IN")}</p>
            </div>
          </div>
          <div className="border-t border-slate-700/50 pt-2 flex justify-between text-xs">
            <span className="text-slate-400">Total Amount</span>
            <span className="text-white font-bold">₹{trip.totalAmount.toLocaleString("en-IN")}</span>
          </div>
        </div>

        {/* Documents */}
        <div className="bg-slate-800/50 rounded-xl p-3">
          <p className="text-xs font-medium text-slate-400 mb-2">Documents</p>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">E-Way Bill</span>
              <span className="text-blue-400">{trip.ewayBillNumber}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Invoice</span>
              <span className="text-blue-400">{trip.invoiceNumber}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">POD Status</span>
              <span className={trip.podUploaded ? "text-emerald-400" : "text-amber-400"}>
                {trip.podUploaded ? "Uploaded" : "Pending"}
              </span>
            </div>
          </div>
        </div>

        {/* Alerts */}
        {trip.alerts && trip.alerts.length > 0 && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
            <p className="text-xs font-medium text-amber-400 mb-2">Active Alerts</p>
            {trip.alerts.map((alert: string, i: number) => (
              <div key={i} className="flex items-start gap-2 text-xs text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <p>{alert}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
