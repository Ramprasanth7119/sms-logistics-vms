"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { mockWarehouse } from "@/legacy/mock-data";
import { Warehouse, Package, ArrowDown, ArrowUp, BarChart3, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export default function WarehousePage() {
  return (
    <div className="flex flex-col h-full">
      <TopBar title="Warehouse Management" subtitle="Inventory & stock control" />

      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {/* KPIs */}
        <div className="grid grid-cols-4 gap-4">
          {[
            { label: "Total Stock Items", value: mockWarehouse.totalStock.toLocaleString(), icon: Package, color: "text-blue-400", bg: "bg-blue-500/10 border-blue-500/20" },
            { label: "Space Available", value: `${mockWarehouse.availableSpace}%`, icon: Warehouse, color: "text-emerald-400", bg: "bg-emerald-500/10 border-emerald-500/20" },
            { label: "Inbound Today", value: mockWarehouse.inboundToday, icon: ArrowDown, color: "text-violet-400", bg: "bg-violet-500/10 border-violet-500/20" },
            { label: "Outbound Today", value: mockWarehouse.outboundToday, icon: ArrowUp, color: "text-amber-400", bg: "bg-amber-500/10 border-amber-500/20" },
          ].map(kpi => (
            <div key={kpi.label} className={cn("border rounded-xl p-4 flex items-center gap-3", kpi.bg)}>
              <div className="w-10 h-10 rounded-xl app-surface-2 flex items-center justify-center">
                <kpi.icon className={cn("w-5 h-5", kpi.color)} />
              </div>
              <div>
                <p className={cn("text-xl font-bold", kpi.color)}>{kpi.value}</p>
                <p className="text-xs app-text-faint">{kpi.label}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Warehouse Locations */}
        <div className="grid grid-cols-2 gap-4">
          {mockWarehouse.locations.map((wh, i) => (
            <motion.div
              key={wh.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.1 }}
              className="app-card p-4"
            >
              <div className="flex justify-between items-start mb-3">
                <div>
                  <p className="text-sm font-semibold app-text">{wh.name}</p>
                  <p className="text-xs app-text-faint">{wh.items.toLocaleString()} items</p>
                </div>
                <span className="text-xs bg-blue-500/20 text-blue-400 rounded-full px-2 py-0.5">
                  {Math.round((wh.used / wh.capacity) * 100)}% Full
                </span>
              </div>
              <div className="mb-2">
                <div className="flex justify-between text-xs text-slate-500 mb-1">
                  <span>Used: {(wh.used / 1000).toFixed(0)}K sq.ft</span>
                  <span>Total: {(wh.capacity / 1000).toFixed(0)}K sq.ft</span>
                </div>
                <Progress value={(wh.used / wh.capacity) * 100} className="h-2" />
              </div>
              <Button size="sm" variant="outline" className="w-full text-xs border-slate-700 text-slate-400 bg-transparent h-7 mt-2">
                View Inventory
              </Button>
            </motion.div>
          ))}
        </div>

        {/* Recent Stock Movements */}
        <div className="bg-slate-900/80 border border-slate-700/50 rounded-xl">
          <div className="flex items-center justify-between p-4 border-b border-slate-700/50">
            <h3 className="text-sm font-semibold text-slate-300">Stock Movements</h3>
            <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7">
              <Plus className="w-3 h-3 mr-1" /> New Entry
            </Button>
          </div>
          <div className="divide-y divide-slate-700/30">
            {mockWarehouse.recentMovements.map(mv => (
              <div key={mv.id} className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <div className={cn("w-8 h-8 rounded-lg flex items-center justify-center",
                    mv.type === "Inbound" ? "bg-emerald-500/20" :
                    mv.type === "Outbound" ? "bg-amber-500/20" : "bg-blue-500/20"
                  )}>
                    {mv.type === "Inbound" ? <ArrowDown className="w-4 h-4 text-emerald-400" /> :
                     mv.type === "Outbound" ? <ArrowUp className="w-4 h-4 text-amber-400" /> :
                     <Package className="w-4 h-4 text-blue-400" />}
                  </div>
                  <div>
                    <p className="text-sm text-slate-200">{mv.sku}</p>
                    <p className="text-xs text-slate-500">{mv.location} · {mv.time}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className={cn("text-sm font-medium",
                    mv.type === "Inbound" ? "text-emerald-400" :
                    mv.type === "Outbound" ? "text-amber-400" : "text-blue-400"
                  )}>{mv.type === "Outbound" ? "-" : "+"}{mv.quantity} units</p>
                  <p className="text-xs text-slate-500">{mv.type}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

