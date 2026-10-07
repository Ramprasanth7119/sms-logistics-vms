"use client";

import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { mockBranches } from "@/legacy/mock-data";

const colors = ["#3b82f6","#8b5cf6","#10b981","#f59e0b","#ec4899","#06b6d4"];

export function BranchPerformance() {
  const data = mockBranches.map(b=>({ name: b.name.replace(" Branch",""), revenue: b.revenue / 100000 }));
  return (
    <div className="app-card p-5">
      <div className="mb-4">
        <h3 className="font-semibold app-text">Branch Performance</h3>
        <p className="text-xs app-text-muted mt-0.5">Revenue in Lakhs (₹)</p>
      </div>
      <div className="chart-container" style={{ height: 200 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top:0, right:16, left:0, bottom:0 }}>
            <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--app-divider)" />
            <XAxis type="number" tick={{ fill:"var(--app-text-muted)", fontSize:10 }} axisLine={false} tickLine={false} tickFormatter={v=>`₹${v}L`} />
            <YAxis type="category" dataKey="name" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} width={56} />
            <Tooltip contentStyle={{ backgroundColor:"var(--app-surface)", border:"1px solid var(--app-border)", borderRadius:"8px", fontSize:"12px", color:"var(--app-text)" }} formatter={(v:any)=>`₹${v.toFixed(1)}L`} />
            <Bar dataKey="revenue" name="Revenue" radius={[0,4,4,0]}>
              {data.map((_,i)=><Cell key={i} fill={colors[i % colors.length]} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
