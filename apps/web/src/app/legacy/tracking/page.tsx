"use client";

import { useState, useEffect, useRef } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { LiveTrackingMap } from "@/legacy/components/tracking/live-tracking-map";
import { VehicleTrackingList } from "@/legacy/components/tracking/vehicle-tracking-list";
import { mockVehicles, mockTrips } from "@/legacy/mock-data";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Maximize2, Minimize2, Layers } from "lucide-react";

export default function TrackingPage() {
  const [selectedVehicle, setSelectedVehicle] = useState<string>("VH001");
  const [fullMap, setFullMap] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 3000);
    return () => clearInterval(interval);
  }, []);

  const liveVehicles = mockVehicles.map(v => ({
    ...v,
    lastLocation: {
      ...v.lastLocation,
      lat: v.lastLocation.lat + (Math.random() - 0.5) * 0.002 * (v.speed > 0 ? 1 : 0),
      lng: v.lastLocation.lng + (Math.random() - 0.5) * 0.002 * (v.speed > 0 ? 1 : 0),
    },
  }));

  const selectedVehicleData = liveVehicles.find(v => v.id === selectedVehicle);
  const selectedTrip = selectedVehicleData?.currentTrip
    ? mockTrips.find(t => t.id === selectedVehicleData.currentTrip)
    : null;

  return (
    <div className="flex flex-col h-full">
      <TopBar
        title="Live GPS Tracking"
        subtitle="Real-time fleet visibility · All vehicles"
      />

      <div className="flex-1 overflow-hidden flex">
        {/* Left Panel - Vehicle List */}
        {!fullMap && (
          <div className="w-80 overflow-y-auto shrink-0 app-surface border-r">
            <div className="p-3 border-b app-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
                <span className="text-sm font-medium app-text-2">Live Vehicles</span>
              </div>
              <Badge variant="secondary" className="text-xs">{liveVehicles.length} total</Badge>
            </div>
            <VehicleTrackingList
              vehicles={liveVehicles}
              selectedId={selectedVehicle}
              onSelect={setSelectedVehicle}
              tick={tick}
            />
          </div>
        )}

        {/* Map Area */}
        <div className="flex-1 relative">
          <LiveTrackingMap
            vehicles={liveVehicles}
            selectedVehicle={selectedVehicleData}
            selectedTrip={selectedTrip}
            tick={tick}
          />

          {/* Map Controls */}
          <div className="absolute top-4 right-4 flex flex-col gap-2">
            <Button
              size="icon"
              variant="secondary"
              onClick={() => setFullMap(!fullMap)}
              className="app-surface border app-border app-text-muted w-8 h-8"
            >
              {fullMap ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </Button>
          </div>

          {/* Live Stats Overlay */}
          <div className="absolute bottom-4 left-4 flex gap-2">
            {[
              { label: "On Trip", value: mockVehicles.filter(v => v.status === "On Trip").length, color: "bg-blue-500/80" },
              { label: "Idle", value: mockVehicles.filter(v => v.status === "Idle").length, color: "bg-amber-500/80" },
              { label: "Maintenance", value: mockVehicles.filter(v => v.status === "Maintenance").length, color: "bg-red-500/80" },
            ].map(stat => (
              <div key={stat.label} className="app-card rounded-lg px-3 py-1.5 flex items-center gap-2 shadow">
                <div className={`w-2 h-2 rounded-full ${stat.color}`} />
                <span className="text-xs app-text-muted">{stat.label}</span>
                <span className="text-sm font-bold app-text">{stat.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
