"use client";

import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { Progress } from "@/components/ui/progress";
import {
  MapPin,
  Truck,
  Clock,
  AlertTriangle,
  CheckCircle2,
  Navigation,
  Timer,
  ArrowRight,
  Plane,
  Activity,
} from "lucide-react";

const statusConfig = {
  "In Transit": {
    color: "text-blue-400",
    bg: "bg-blue-500/10 border-blue-500/30",
    dot: "bg-blue-400",
    icon: Navigation,
    animate: true,
  },
  "Near Destination": {
    color: "text-amber-400",
    bg: "bg-amber-500/10 border-amber-500/30",
    dot: "bg-amber-400",
    icon: Timer,
    animate: true,
  },
  "Delivered": {
    color: "text-emerald-400",
    bg: "bg-emerald-500/10 border-emerald-500/30",
    dot: "bg-emerald-400",
    icon: CheckCircle2,
    animate: false,
  },
  "Scheduled": {
    color: "text-slate-400",
    bg: "bg-slate-500/10 border-slate-500/30",
    dot: "bg-slate-400",
    icon: Clock,
    animate: false,
  },
  "Delayed": {
    color: "text-red-400",
    bg: "bg-red-500/10 border-red-500/30",
    dot: "bg-red-400",
    icon: AlertTriangle,
    animate: true,
  },
};

interface FlightBoardProps {
  trips: any[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  currentTime: Date;
}

export function FlightBoard({ trips, selectedId, onSelect, currentTime }: FlightBoardProps) {
  return (
    <div className="space-y-3">
      {/* Board Header */}
      <div className="flex items-center gap-3 mb-4">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-blue-400" />
          <span className="text-sm font-medium text-slate-300">DEPARTURES & ARRIVALS</span>
        </div>
        <div className="flex-1 h-px bg-slate-700/50" />
        <div className="flex items-center gap-1.5 bg-slate-800 rounded-lg px-3 py-1.5">
          <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
          <span className="text-xs text-slate-400">
            {currentTime.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </span>
        </div>
      </div>

      {/* Column Headers (Airport style) */}
      <div className="grid grid-cols-12 gap-3 px-4 py-2 text-xs font-medium text-slate-500 uppercase tracking-wider border-b border-slate-700/50">
        <div className="col-span-1">Gate</div>
        <div className="col-span-2">LR / Vehicle</div>
        <div className="col-span-3">Route</div>
        <div className="col-span-1 text-center">Dep</div>
        <div className="col-span-1 text-center">ETA</div>
        <div className="col-span-2">Progress</div>
        <div className="col-span-2">Status</div>
      </div>

      {/* Trip Rows */}
      <AnimatePresence>
        {trips.map((trip, index) => {
          const config = statusConfig[trip.status as keyof typeof statusConfig] || statusConfig["Scheduled"];
          const StatusIcon = config.icon;
          const isSelected = selectedId === trip.id;
          const isNearDest = trip.status === "Near Destination";
          const isDelayed = trip.status === "Delayed";

          return (
            <motion.div
              key={trip.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, delay: index * 0.03 }}
              onClick={() => onSelect(isSelected ? null : trip.id)}
              className={cn(
                "grid grid-cols-12 gap-3 px-4 py-3.5 rounded-xl border cursor-pointer transition-all duration-200",
                config.bg,
                isSelected && "ring-2 ring-blue-500/50",
                "hover:brightness-110",
                isNearDest && "ring-1 ring-amber-500/50 shadow-lg shadow-amber-900/20",
                isDelayed && "ring-1 ring-red-500/50"
              )}
            >
              {/* Gate */}
              <div className="col-span-1 flex items-center">
                <div className="text-center">
                  <div className="text-xs font-bold text-slate-300">{trip.gate}</div>
                  <Truck className="w-3.5 h-3.5 text-slate-500 mt-0.5 mx-auto" />
                </div>
              </div>

              {/* LR / Vehicle */}
              <div className="col-span-2 flex flex-col justify-center min-w-0">
                <p className="text-xs font-bold text-slate-100 truncate">{trip.lrNumber}</p>
                <p className="text-xs text-slate-500 truncate">{trip.vehicle}</p>
                {trip.alerts > 0 && (
                  <div className="flex items-center gap-1 mt-1">
                    <AlertTriangle className="w-3 h-3 text-amber-400" />
                    <span className="text-xs text-amber-400">{trip.alerts} alert{trip.alerts > 1 ? "s" : ""}</span>
                  </div>
                )}
              </div>

              {/* Route */}
              <div className="col-span-3 flex items-center gap-1.5">
                <div className="flex items-center gap-1 text-xs min-w-0">
                  <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                  <span className="text-slate-300 font-medium truncate">{trip.origin}</span>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-600 shrink-0" />
                <div className="flex items-center gap-1 text-xs min-w-0">
                  <MapPin className="w-3 h-3 text-blue-400 shrink-0" />
                  <span className="text-slate-300 font-medium truncate">{trip.destination}</span>
                </div>
              </div>

              {/* Departure */}
              <div className="col-span-1 flex flex-col items-center justify-center">
                <p className="text-xs font-semibold text-slate-200">{trip.departure}</p>
                <p className="text-xs text-slate-600">Dep</p>
              </div>

              {/* ETA */}
              <div className="col-span-1 flex flex-col items-center justify-center">
                <p className={cn("text-xs font-semibold", isDelayed ? "text-red-400" : isNearDest ? "text-amber-400" : "text-slate-200")}>
                  {trip.eta}
                </p>
                <p className="text-xs text-slate-600">ETA</p>
              </div>

              {/* Progress */}
              <div className="col-span-2 flex flex-col justify-center gap-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">{trip.progress}%</span>
                  <span className="text-slate-600">{trip.remaining}</span>
                </div>
                <div className="relative">
                  <Progress value={trip.progress} className="h-1.5" />
                  {config.animate && (
                    <motion.div
                      className={cn("absolute top-0 h-1.5 w-2 rounded-full opacity-80", config.dot)}
                      style={{ left: `${trip.progress}%`, transform: "translateX(-50%)" }}
                      animate={{ scale: [1, 1.5, 1] }}
                      transition={{ repeat: Infinity, duration: 1.5 }}
                    />
                  )}
                </div>
                <p className="text-xs text-slate-600">{trip.distance}</p>
              </div>

              {/* Status */}
              <div className="col-span-2 flex items-center">
                <div className="space-y-1">
                  <div className={cn("flex items-center gap-1.5 text-xs font-medium", config.color)}>
                    <div className={cn("w-1.5 h-1.5 rounded-full", config.dot, config.animate && "animate-pulse")} />
                    <StatusIcon className="w-3.5 h-3.5" />
                    <span className="truncate">{trip.status}</span>
                  </div>
                  <p className="text-xs text-slate-600">{trip.cargo}</p>
                  <p className="text-xs text-slate-500">{trip.driver}</p>
                </div>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>

      {trips.length === 0 && (
        <div className="text-center py-16 text-slate-500">
          <Truck className="w-12 h-12 mx-auto mb-3 opacity-30" />
          <p>No trips found for the selected filter</p>
        </div>
      )}
    </div>
  );
}
