"use client";

import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { mockFuelData } from "@/legacy/mock-data";

export function FuelChart() {
  return (
    <div className="app-card p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="font-semibold app-text">Fuel Analytics</h3>
          <p className="text-xs app-text-muted mt-0.5">7-day consumption & efficiency</p>
        </div>
        <div className="flex items-center gap-3 text-xs app-text-muted">
          <span className="flex items-center gap-1"><span className="w-3 h-2 bg-orange-400 rounded-sm inline-block"/>Consumption</span>
          <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-cyan-400 inline-block"/>Efficiency</span>
        </div>
      </div>
      <div className="chart-container" style={{ height: 200 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={mockFuelData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
            <XAxis dataKey="date" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} />
            <YAxis yAxisId="l" tick={{ fill:"var(--app-text-muted)", fontSize:10 }} axisLine={false} tickLine={false} />
            <YAxis yAxisId="r" orientation="right" domain={[3.5,5]} tick={{ fill:"var(--app-text-muted)", fontSize:10 }} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={{ backgroundColor:"var(--app-surface)", border:"1px solid var(--app-border)", borderRadius:"8px", fontSize:"12px", color:"var(--app-text)" }} />
            <Bar yAxisId="l" dataKey="consumption" name="Consumption (L)" fill="#f97316" fillOpacity={0.85} radius={[4,4,0,0]} />
            <Line yAxisId="r" type="monotone" dataKey="efficiency" name="km/L" stroke="#22d3ee" strokeWidth={2} dot={{ fill:"#22d3ee", r:3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
