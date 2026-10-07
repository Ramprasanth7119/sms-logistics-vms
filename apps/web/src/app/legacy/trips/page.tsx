"use client";

import { useState, useEffect } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { FlightBoard } from "@/legacy/components/trips/flight-board";
import { TripDetailPanel } from "@/legacy/components/trips/trip-detail-panel";
import { NewTripModal } from "@/legacy/components/trips/new-trip-modal";
import { mockFlightBoard, mockTrips } from "@/legacy/mock-data";
import { Button } from "@/components/ui/button";
import { Plus, Download } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

export default function TripsPage() {
  const [selectedTrip, setSelectedTrip] = useState<string | null>(null);
  const [showNewTrip, setShowNewTrip] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const interval = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  const filters = [
    { key: "all",              label: "All Trips",    count: mockFlightBoard.length },
    { key: "In Transit",       label: "In Transit",   count: mockFlightBoard.filter(t=>t.status==="In Transit").length },
    { key: "Near Destination", label: "Near Dest",    count: mockFlightBoard.filter(t=>t.status==="Near Destination").length },
    { key: "Delayed",          label: "Delayed",      count: mockFlightBoard.filter(t=>t.status==="Delayed").length },
    { key: "Delivered",        label: "Delivered",    count: mockFlightBoard.filter(t=>t.status==="Delivered").length },
    { key: "Scheduled",        label: "Scheduled",    count: mockFlightBoard.filter(t=>t.status==="Scheduled").length },
  ];

  const filtered = filter === "all" ? mockFlightBoard : mockFlightBoard.filter(t=>t.status===filter);
  const selectedTripData = mockTrips.find(t=>t.id===selectedTrip);

  return (
    <div className="flex flex-col h-full">
      <TopBar
        title="Trip Management — Flight Board"
        subtitle={`Live tracking · ${currentTime.toLocaleTimeString("en-IN")}`}
      />

      <div className="flex-1 overflow-hidden flex flex-col min-h-0">
        {/* Toolbar */}
        <div className="px-4 py-3 flex items-center justify-between gap-4 app-topbar shrink-0 flex-wrap">
          <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide">
            {filters.map(f=>(
              <button
                key={f.key}
                onClick={()=>setFilter(f.key)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all ${
                  filter===f.key
                    ? "bg-blue-600 text-white"
                    : "app-surface-2 app-text-muted hover:app-text"
                }`}
              >
                {f.label}
                <span className={`text-xs px-1 rounded ${filter===f.key?"bg-blue-500/40":"bg-black/10 dark:bg-white/10"}`}>
                  {f.count}
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" className="text-xs">
              <Download className="w-3.5 h-3.5 mr-1.5" /> Export
            </Button>
            <Button size="sm" onClick={()=>setShowNewTrip(true)} className="text-xs bg-blue-600 hover:bg-blue-700 text-white">
              <Plus className="w-3.5 h-3.5 mr-1.5" /> New Trip
            </Button>
          </div>
        </div>

        {/* Board + Detail Panel */}
        <div className="flex-1 overflow-hidden flex min-h-0">
          <div className={`flex-1 overflow-y-auto p-4 transition-all ${selectedTrip?"lg:max-w-[calc(100%-380px)]":""}`}>
            <FlightBoard trips={filtered} selectedId={selectedTrip} onSelect={setSelectedTrip} currentTime={currentTime} />
          </div>

          <AnimatePresence>
            {selectedTrip && selectedTripData && (
              <motion.div
                key="detail"
                initial={{ opacity:0, x:40 }}
                animate={{ opacity:1, x:0 }}
                exit={{ opacity:0, x:40 }}
                className="w-full lg:w-[380px] xl:w-[420px] shrink-0 overflow-y-auto app-surface border-l app-border"
              >
                <TripDetailPanel trip={selectedTripData} onClose={()=>setSelectedTrip(null)} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {showNewTrip && <NewTripModal onClose={()=>setShowNewTrip(false)} />}
    </div>
  );
}
