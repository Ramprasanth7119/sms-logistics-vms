"use client";

import { useState } from "react";
import { AlertTriangle, Zap, CheckCircle, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";

const cfg = {
  critical: { icon: AlertTriangle, cls: "text-red-500",    bg: "bg-red-500/10 border-red-500/25" },
  warning:  { icon: Zap,           cls: "text-amber-500",  bg: "bg-amber-500/10 border-amber-500/25" },
  success:  { icon: CheckCircle,   cls: "text-emerald-500",bg: "bg-emerald-500/10 border-emerald-500/25" },
  info:     { icon: Info,          cls: "text-blue-500",   bg: "bg-blue-500/10 border-blue-500/25" },
};

interface Alert {
  id: string; type: string; severity: keyof typeof cfg;
  vehicle: string; message: string; time: string; acknowledged: boolean;
}

export function LiveAlerts({ alerts }: { alerts: Alert[] }) {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const visible = alerts.filter(a => !dismissed.includes(a.id));

  return (
    <div className="app-card p-5 h-full flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="font-semibold app-text">Live Alerts</h3>
          <p className="text-xs app-text-muted mt-0.5">{visible.filter(a=>!a.acknowledged).length} unread</p>
        </div>
        <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto scrollbar-hide">
        <AnimatePresence>
          {visible.map(alert => {
            const c = cfg[alert.severity];
            const Icon = c.icon;
            return (
              <motion.div
                key={alert.id}
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                className={cn("border rounded-lg p-3 relative", c.bg)}
              >
                <button
                  onClick={() => setDismissed(d=>[...d,alert.id])}
                  className="absolute top-2 right-2 app-text-faint hover:app-text-muted"
                >
                  <X className="w-3 h-3" />
                </button>
                <div className="flex items-start gap-2 pr-4">
                  <Icon className={cn("w-4 h-4 mt-0.5 shrink-0", c.cls)} />
                  <div className="min-w-0">
                    <p className="text-xs font-medium app-text leading-tight">{alert.message}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs app-text-faint">{alert.vehicle}</span>
                      <span className="app-text-faint">·</span>
                      <span className="text-xs app-text-faint">
                        {new Date(alert.time).toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"})}
                      </span>
                    </div>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
