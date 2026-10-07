"use client";

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";

export function FleetStatusChart({ stats }: { stats: any }) {
  const available = Math.max(0, stats.activeVehicles - stats.onTripVehicles - stats.idleVehicles);
  const data = [
    { name: "On Trip",      value: stats.onTripVehicles,    color: "#3b82f6" },
    { name: "Idle",         value: stats.idleVehicles,      color: "#f59e0b" },
    { name: "Available",    value: available,                color: "#10b981" },
    { name: "Maintenance",  value: stats.maintenanceVehicles,color: "#ef4444" },
  ];

  return (
    <div className="app-card p-5 h-full flex flex-col">
      <div className="mb-3">
        <h3 className="font-semibold app-text">Fleet Status</h3>
        <p className="text-xs app-text-muted mt-0.5">{stats.totalVehicles} total vehicles</p>
      </div>
      <div className="chart-container" style={{ height: 180 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} cx="50%" cy="50%" innerRadius={46} outerRadius={76} paddingAngle={3} dataKey="value">
              {data.map((e, i) => <Cell key={i} fill={e.color} />)}
            </Pie>
            <Tooltip
              contentStyle={{ backgroundColor:"var(--app-surface)", border:"1px solid var(--app-border)", borderRadius:"8px", fontSize:"12px", color:"var(--app-text)" }}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <div className="grid grid-cols-2 gap-2 mt-3">
        {data.map(item => (
          <div key={item.name} className="flex items-center gap-2 rounded-lg p-2" style={{ background:"var(--app-surface-2)" }}>
            <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: item.color }} />
            <div className="min-w-0">
              <p className="text-xs app-text-muted truncate">{item.name}</p>
              <p className="text-sm font-bold app-text">{item.value}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
