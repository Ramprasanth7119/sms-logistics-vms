"use client";

import { cn } from "@/lib/utils";
import { Truck, Navigation, AlertTriangle } from "lucide-react";

const statusConfig = {
  "On Trip": { color: "text-blue-400", dot: "bg-blue-400", bg: "bg-blue-500/10" },
  "Idle": { color: "text-amber-400", dot: "bg-amber-400", bg: "bg-amber-500/10" },
  "Maintenance": { color: "text-red-400", dot: "bg-red-400", bg: "bg-red-500/10" },
  "Available": { color: "text-emerald-400", dot: "bg-emerald-400", bg: "bg-emerald-500/10" },
};

interface VehicleTrackingListProps {
  vehicles: any[];
  selectedId: string;
  onSelect: (id: string) => void;
  tick: number;
}

export function VehicleTrackingList({ vehicles, selectedId, onSelect, tick }: VehicleTrackingListProps) {
  return (
    <div className="divide-y divide-slate-800">
      {vehicles.map((v) => {
        const config = statusConfig[v.status as keyof typeof statusConfig] || statusConfig["Available"];
        const isSelected = v.id === selectedId;

        return (
          <button
            key={v.id}
            onClick={() => onSelect(v.id)}
            className={cn(
              "w-full text-left p-3 transition-all hover:bg-slate-800/50",
              isSelected && "bg-slate-800/80 border-l-2 border-blue-500"
            )}
          >
            <div className="flex items-start gap-2.5">
              <div className={cn("w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5", config.bg)}>
                <Truck className={cn("w-4 h-4", config.color)} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-0.5">
                  <p className="text-sm font-medium text-slate-200 truncate">{v.regNumber}</p>
                  <div className={cn("flex items-center gap-1 text-xs", config.color)}>
                    <div className={cn("w-1.5 h-1.5 rounded-full", config.dot, v.speed > 0 && "animate-pulse")} />
                    <span>{v.speed > 0 ? `${v.speed} km/h` : "0"}</span>
                  </div>
                </div>
                <p className="text-xs text-slate-500 truncate">{v.lastLocation.address}</p>
                <div className="flex items-center justify-between mt-1">
                  <span className={cn("text-xs", config.color)}>{v.status}</span>
                  {v.driver && <span className="text-xs text-slate-600 truncate max-w-24">{v.driver}</span>}
                </div>
                {v.status === "On Trip" && (
                  <div className="mt-1 flex items-center gap-1">
                    <div className="flex-1 bg-slate-700 rounded-full h-1">
                      <div className="bg-blue-500 h-1 rounded-full" style={{ width: "56%" }} />
                    </div>
                    <span className="text-xs text-slate-600">56%</span>
                  </div>
                )}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
