"use client";

import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer,
} from "recharts";

interface RevenueData { month: string; revenue: number; expense: number; profit: number; }

const fmt = (v: number) => `₹${(v / 100000).toFixed(1)}L`;

const TooltipContent = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="app-card p-3 shadow-xl text-xs space-y-1">
      <p className="font-semibold app-text mb-1">{label}</p>
      {payload.map((p: any) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full inline-block" style={{ background: p.color }} />
          <span className="app-text-muted">{p.name}:</span>
          <span className="app-text font-medium">{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
};

export function RevenueChart({ data }: { data: RevenueData[] }) {
  return (
    <div className="app-card p-5 h-full">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h3 className="font-semibold app-text">Revenue & Profitability</h3>
          <p className="text-xs app-text-muted mt-0.5">8-month trend analysis</p>
        </div>
        <div className="flex items-center gap-4 text-xs app-text-muted">
          {[["#60a5fa","Revenue"],["#f87171","Expense"],["#34d399","Profit"]].map(([c,l])=>(
            <span key={l} className="flex items-center gap-1.5">
              <span className="w-3 h-1.5 rounded-full inline-block" style={{background:c}}/>
              {l}
            </span>
          ))}
        </div>
      </div>
      <div className="chart-container" style={{ height: 240 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            <defs>
              {[["Revenue","#60a5fa"],["Expense","#f87171"],["Profit","#34d399"]].map(([n,c])=>(
                <linearGradient key={n} id={`g${n}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%"  stopColor={c} stopOpacity={0.3}/>
                  <stop offset="95%" stopColor={c} stopOpacity={0}/>
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
            <XAxis dataKey="month" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} />
            <YAxis tickFormatter={fmt} tick={{ fill:"var(--app-text-muted)", fontSize:10 }} axisLine={false} tickLine={false} />
            <Tooltip content={<TooltipContent />} />
            <Area type="monotone" dataKey="revenue" name="Revenue" stroke="#60a5fa" fill="url(#gRevenue)" strokeWidth={2} />
            <Area type="monotone" dataKey="expense" name="Expense" stroke="#f87171" fill="url(#gExpense)" strokeWidth={2} />
            <Area type="monotone" dataKey="profit"  name="Profit"  stroke="#34d399" fill="url(#gProfit)"  strokeWidth={2} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
