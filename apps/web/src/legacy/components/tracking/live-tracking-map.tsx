"use client";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { Truck, MapPin, Navigation, AlertTriangle, Clock, Fuel, Activity } from "lucide-react";
import { cn } from "@/lib/utils";

const statusColors: Record<string, string> = {
  "On Trip": "#3b82f6",
  "Idle": "#f59e0b",
  "Maintenance": "#ef4444",
  "Available": "#10b981",
};

// Approximate India map bounds for scaling
const MAP_BOUNDS = { minLat: 8, maxLat: 36, minLng: 68, maxLng: 97 };

function latLngToPercent(lat: number, lng: number) {
  const x = ((lng - MAP_BOUNDS.minLng) / (MAP_BOUNDS.maxLng - MAP_BOUNDS.minLng)) * 100;
  const y = ((MAP_BOUNDS.maxLat - lat) / (MAP_BOUNDS.maxLat - MAP_BOUNDS.minLat)) * 100;
  return { x: Math.min(95, Math.max(5, x)), y: Math.min(95, Math.max(5, y)) };
}

export function LiveTrackingMap({ vehicles, selectedVehicle, selectedTrip, tick }: any) {
  const [tooltip, setTooltip] = useState<string | null>(null);

  const selectedPos = selectedVehicle
    ? latLngToPercent(selectedVehicle.lastLocation.lat, selectedVehicle.lastLocation.lng)
    : null;

  return (
    <div className="relative w-full h-full app-bg overflow-hidden">
      {/* India Map SVG Background */}
      <div className="absolute inset-0 flex items-center justify-center opacity-10">
        <svg viewBox="0 0 600 700" className="w-full h-full max-w-2xl">
          {/* Simplified India outline */}
          <path
            d="M200,80 L280,60 L360,80 L400,140 L420,200 L440,260 L460,320 L450,380 L420,440 L380,500 L340,560 L300,620 L280,580 L260,540 L240,490 L220,440 L200,380 L180,320 L160,260 L160,200 L170,140 Z"
            fill="none"
            stroke="#475569"
            strokeWidth="3"
          />
          {/* State boundary lines (approximate) */}
          <line x1="200" y1="200" x2="420" y2="200" stroke="#334155" strokeWidth="1" />
          <line x1="190" y1="300" x2="450" y2="300" stroke="#334155" strokeWidth="1" />
          <line x1="200" y1="400" x2="430" y2="400" stroke="#334155" strokeWidth="1" />
        </svg>
      </div>

      {/* Grid overlay */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: `
            linear-gradient(rgba(30,41,59,0.4) 1px, transparent 1px),
            linear-gradient(90deg, rgba(30,41,59,0.4) 1px, transparent 1px)
          `,
          backgroundSize: "60px 60px",
        }}
      />

      {/* Route path for selected trip */}
      {selectedTrip && (
        <svg className="absolute inset-0 w-full h-full pointer-events-none">
          <defs>
            <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orient="auto">
              <polygon points="0 0, 10 3.5, 0 7" fill="#3b82f6" opacity="0.6" />
            </marker>
          </defs>
          {selectedTrip.route && selectedTrip.route.map((point: any, i: number) => {
            if (i === 0) return null;
            const prev = latLngToPercent(selectedTrip.route[i - 1].lat, selectedTrip.route[i - 1].lng);
            const curr = latLngToPercent(point.lat, point.lng);
            return (
              <line
                key={i}
                x1={`${prev.x}%`}
                y1={`${prev.y}%`}
                x2={`${curr.x}%`}
                y2={`${curr.y}%`}
                stroke="#3b82f6"
                strokeWidth="2"
                strokeDasharray="6 3"
                opacity="0.5"
                markerEnd="url(#arrowhead)"
              />
            );
          })}
        </svg>
      )}

      {/* Vehicle Markers */}
      {vehicles.map((vehicle: any) => {
        const pos = latLngToPercent(vehicle.lastLocation.lat, vehicle.lastLocation.lng);
        const color = statusColors[vehicle.status] || "#64748b";
        const isSelected = vehicle.id === selectedVehicle?.id;

        return (
          <div
            key={vehicle.id}
            className="absolute transform -translate-x-1/2 -translate-y-1/2 cursor-pointer z-10"
            style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
            onMouseEnter={() => setTooltip(vehicle.id)}
            onMouseLeave={() => setTooltip(null)}
          >
            {/* Pulse ring for moving vehicles */}
            {vehicle.speed > 0 && (
              <motion.div
                className="absolute inset-0 rounded-full"
                style={{ backgroundColor: color }}
                animate={{ scale: [1, 2.5, 1], opacity: [0.5, 0, 0.5] }}
                transition={{ repeat: Infinity, duration: 2 }}
              />
            )}

            {/* Vehicle icon */}
            <motion.div
              animate={isSelected ? { scale: [1, 1.2, 1] } : {}}
              transition={{ repeat: Infinity, duration: 2 }}
              className={cn(
                "relative w-8 h-8 rounded-full flex items-center justify-center border-2 transition-all",
                isSelected ? "w-10 h-10 z-20" : ""
              )}
              style={{
                backgroundColor: `${color}30`,
                borderColor: color,
                boxShadow: isSelected ? `0 0 20px ${color}60` : "none",
              }}
            >
              <Truck className="w-4 h-4" style={{ color }} />
            </motion.div>

            {/* Tooltip */}
            {tooltip === vehicle.id && (
              <motion.div
                initial={{ opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-slate-900 border border-slate-700 rounded-lg p-2.5 shadow-xl z-30 w-48"
              >
                <p className="text-xs font-bold text-white mb-1">{vehicle.regNumber}</p>
                <p className="text-xs text-slate-400 mb-1">{vehicle.lastLocation.address}</p>
                <div className="flex justify-between text-xs">
                  <span style={{ color }} className="font-medium">{vehicle.status}</span>
                  <span className="text-slate-500">{vehicle.speed} km/h</span>
                </div>
                {vehicle.driver && (
                  <p className="text-xs text-slate-500 mt-1">{vehicle.driver}</p>
                )}
              </motion.div>
            )}
          </div>
        );
      })}

      {/* Selected Vehicle Detail Card */}
      {selectedVehicle && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="absolute top-4 left-4 bg-slate-900/95 border border-slate-700/70 rounded-xl p-4 w-72 shadow-2xl"
        >
          <div className="flex items-start justify-between mb-3">
            <div>
              <p className="text-sm font-bold text-white">{selectedVehicle.regNumber}</p>
              <p className="text-xs text-slate-400">{selectedVehicle.make} {selectedVehicle.model}</p>
            </div>
            <div
              className="text-xs px-2 py-0.5 rounded-full font-medium"
              style={{
                backgroundColor: `${statusColors[selectedVehicle.status]}20`,
                color: statusColors[selectedVehicle.status],
              }}
            >
              {selectedVehicle.status}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 mb-3">
            <div className="bg-slate-800/80 rounded-lg p-2 text-center">
              <Navigation className="w-3.5 h-3.5 text-blue-400 mx-auto mb-0.5" />
              <p className="text-sm font-bold text-white">{selectedVehicle.speed}</p>
              <p className="text-xs text-slate-500">km/h</p>
            </div>
            <div className="bg-slate-800/80 rounded-lg p-2 text-center">
              <Fuel className="w-3.5 h-3.5 text-amber-400 mx-auto mb-0.5" />
              <p className="text-sm font-bold text-white">{selectedVehicle.fuel}%</p>
              <p className="text-xs text-slate-500">Fuel</p>
            </div>
            <div className="bg-slate-800/80 rounded-lg p-2 text-center">
              <Activity className="w-3.5 h-3.5 text-emerald-400 mx-auto mb-0.5" />
              <p className="text-sm font-bold text-white">{selectedVehicle.engineStatus}</p>
              <p className="text-xs text-slate-500">Engine</p>
            </div>
          </div>

          <div className="flex items-start gap-2 text-xs">
            <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
            <p className="text-slate-400">{selectedVehicle.lastLocation.address}</p>
          </div>

          {selectedVehicle.driver && (
            <div className="mt-2 pt-2 border-t border-slate-700/50 flex items-center justify-between text-xs">
              <span className="text-slate-500">Driver</span>
              <span className="text-slate-300 font-medium">{selectedVehicle.driver}</span>
            </div>
          )}

          {selectedTrip && (
            <div className="mt-2 pt-2 border-t border-slate-700/50">
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-500">Trip Progress</span>
                <span className="text-slate-300">{selectedTrip.progress}%</span>
              </div>
              <div className="bg-slate-700 rounded-full h-1.5">
                <div
                  className="bg-blue-500 h-1.5 rounded-full transition-all duration-1000"
                  style={{ width: `${selectedTrip.progress}%` }}
                />
              </div>
              <div className="flex justify-between text-xs mt-1">
                <span className="text-slate-600">{selectedTrip.origin.name.split(" ")[0]}</span>
                <span className="text-slate-600">{selectedTrip.destination.name.split(" ")[0]}</span>
              </div>
            </div>
          )}
        </motion.div>
      )}

      {/* Map Legend */}
      <div className="absolute bottom-4 right-4 bg-slate-900/90 border border-slate-700/50 rounded-lg p-3">
        <p className="text-xs text-slate-500 mb-2 font-medium">LEGEND</p>
        {Object.entries(statusColors).map(([status, color]) => (
          <div key={status} className="flex items-center gap-2 mb-1.5">
            <div className="w-3 h-3 rounded-full border-2" style={{ borderColor: color, backgroundColor: `${color}20` }} />
            <span className="text-xs text-slate-400">{status}</span>
          </div>
        ))}
      </div>

      {/* No Google Maps notice */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center pointer-events-none">
        <div className="bg-slate-900/60 backdrop-blur-sm rounded-xl p-4 border border-slate-700/30">
          <p className="text-slate-400 text-sm font-medium">India Fleet Tracking Map</p>
          <p className="text-slate-600 text-xs mt-1">Connect Google Maps API for satellite view</p>
        </div>
      </div>
    </div>
  );
}
