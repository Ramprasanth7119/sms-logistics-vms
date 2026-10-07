"use client";

import { useState, useEffect } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { mockAlerts } from "@/legacy/mock-data";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle, Bell, CheckCircle2, Info, Zap, Clock, MapPin, Truck, Volume2, Filter } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const severityConfig = {
  critical: { icon: AlertTriangle, color: "text-red-400", bg: "bg-red-500/10 border-red-500/30", badge: "Destructive" },
  warning: { icon: Zap, color: "text-amber-400", bg: "bg-amber-500/10 border-amber-500/30", badge: "Warning" },
  success: { icon: CheckCircle2, color: "text-emerald-400", bg: "bg-emerald-500/10 border-emerald-500/30", badge: "Success" },
  info: { icon: Info, color: "text-blue-400", bg: "bg-blue-500/10 border-blue-500/30", badge: "Info" },
};

const typeConfig = {
  speed: { label: "Speed Alert", icon: Zap },
  geofence: { label: "Geo-fence", icon: MapPin },
  document: { label: "Document", icon: AlertTriangle },
  idle: { label: "Idle Alert", icon: Clock },
  delivery: { label: "Delivery", icon: CheckCircle2 },
  eta: { label: "ETA Alert", icon: Bell },
};

// Extra mock alerts for the page
const allAlerts = [
  ...mockAlerts,
  {
    id: "ALT007",
    type: "speed",
    severity: "warning" as const,
    vehicle: "KA01EF9012",
    message: "Speed 72 kmph on NH-44 restricted zone (60 kmph)",
    location: "Hosur, Karnataka",
    time: "2026-05-11T11:45:00",
    acknowledged: false,
  },
  {
    id: "ALT008",
    type: "idle",
    severity: "info" as const,
    vehicle: "TN09KL2345",
    message: "Engine ON but vehicle idle for 20 minutes at Chennai Port",
    location: "Chennai Port",
    time: "2026-05-11T12:00:00",
    acknowledged: false,
  },
  {
    id: "ALT009",
    type: "geofence",
    severity: "warning" as const,
    vehicle: "WB01QR8901",
    message: "Vehicle exited designated route - 2.3 km deviation detected",
    location: "Kolkata Bypass",
    time: "2026-05-11T08:15:00",
    acknowledged: false,
  },
];

export default function AlertsPage() {
  const [alerts, setAlerts] = useState(allAlerts);
  const [filter, setFilter] = useState("all");
  const [liveAlert, setLiveAlert] = useState<typeof allAlerts[0] | null>(null);

  // Simulate a new live alert every 15 seconds
  useEffect(() => {
    const timeout = setTimeout(() => {
      const newAlert = {
        id: `ALT_LIVE_${Date.now()}`,
        type: "eta" as const,
        severity: "info" as const,
        vehicle: "GJ01IJ7890",
        message: "LIVE: Vehicle TR2024005 is 15 km from IOCL Depot — ETA ~20 min",
        location: "Ahmedabad Outskirts",
        time: new Date().toISOString(),
        acknowledged: false,
      };
      setLiveAlert(newAlert);
      setAlerts(a => [newAlert, ...a]);
      setTimeout(() => setLiveAlert(null), 5000);
    }, 8000);
    return () => clearTimeout(timeout);
  }, []);

  const filtered = filter === "all"
    ? alerts
    : filter === "unread"
    ? alerts.filter(a => !a.acknowledged)
    : alerts.filter(a => a.severity === filter);

  const acknowledge = (id: string) => {
    setAlerts(a => a.map(alert => alert.id === id ? { ...alert, acknowledged: true } : alert));
  };

  const acknowledgeAll = () => {
    setAlerts(a => a.map(alert => ({ ...alert, acknowledged: true })));
  };

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Alerts & Notifications" subtitle="Real-time fleet monitoring" />

      {/* Live Alert Toast */}
      <AnimatePresence>
        {liveAlert && (
          <motion.div
            initial={{ opacity: 0, y: -50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -50 }}
            className="fixed top-4 right-4 z-50 bg-blue-600 text-white rounded-xl p-4 shadow-2xl w-80"
          >
            <div className="flex items-start gap-2">
              <Volume2 className="w-4 h-4 mt-0.5 shrink-0 animate-pulse" />
              <div>
                <p className="text-sm font-semibold">New Alert</p>
                <p className="text-xs text-blue-100">{liveAlert.message}</p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Stats Bar */}
      <div className="px-6 py-3 app-topbar grid grid-cols-4 gap-4">
        {[
          { label: "Total Alerts", value: alerts.length, color: "text-slate-300" },
          { label: "Critical", value: alerts.filter(a => a.severity === "critical").length, color: "text-red-400" },
          { label: "Unread", value: alerts.filter(a => !a.acknowledged).length, color: "text-amber-400" },
          { label: "Today", value: alerts.length, color: "text-blue-400" },
        ].map(stat => (
          <div key={stat.label} className="text-center">
            <p className={cn("text-xl font-bold", stat.color)}>{stat.value}</p>
            <p className="text-xs app-text-faint">{stat.label}</p>
          </div>
        ))}
      </div>

      <div className="flex-1 overflow-hidden flex flex-col p-6">
        {/* Controls */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex gap-2">
            {[
              { key: "all", label: "All" },
              { key: "unread", label: "Unread" },
              { key: "critical", label: "Critical" },
              { key: "warning", label: "Warning" },
              { key: "info", label: "Info" },
            ].map(f => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-medium transition-all",
                  filter === f.key ? "bg-blue-600 text-white" : "app-surface-2 app-text-muted"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={acknowledgeAll}
            className="text-xs"
          >
            <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
            Acknowledge All
          </Button>
        </div>

        {/* Alert List */}
        <div className="flex-1 overflow-y-auto space-y-2">
          <AnimatePresence>
            {filtered.map((alert, i) => {
              const config = severityConfig[alert.severity as keyof typeof severityConfig] ?? severityConfig.info;
              const typeInfo = typeConfig[alert.type as keyof typeof typeConfig];
              const Icon = config.icon;
              const TypeIcon = typeInfo?.icon || Bell;

              return (
                <motion.div
                  key={alert.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ delay: i * 0.03 }}
                  className={cn(
                    "border rounded-xl p-4 transition-all",
                    config.bg,
                    !alert.acknowledged && "ring-1 ring-inset ring-white/5"
                  )}
                >
                  <div className="flex items-start gap-3">
                    <div className={cn("w-9 h-9 rounded-xl flex items-center justify-center app-surface-2 shrink-0")}>
                      <Icon className={cn("w-4 h-4", config.color)} />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 mb-0.5">
                            <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", config.bg, config.color)}>
                              {typeInfo?.label || alert.type}
                            </span>
                            {!alert.acknowledged && (
                              <div className="w-2 h-2 rounded-full bg-blue-400" />
                            )}
                          </div>
                          <p className="text-sm app-text font-medium">{alert.message}</p>
                        </div>
                        {!alert.acknowledged && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => acknowledge(alert.id)}
                            className="text-xs app-text-faint shrink-0 h-7"
                          >
                            Ack
                          </Button>
                        )}
                      </div>

                      <div className="flex items-center gap-4 mt-2 text-xs app-text-faint">
                        <div className="flex items-center gap-1">
                          <Truck className="w-3 h-3" />
                          <span>{alert.vehicle}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <MapPin className="w-3 h-3" />
                          <span>{alert.location}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          <span>
                            {new Date(alert.time).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>
                        {alert.acknowledged && (
                          <div className="flex items-center gap-1 text-emerald-500">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Acknowledged</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

