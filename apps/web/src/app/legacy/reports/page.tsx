"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { mockRevenueData, mockBranches, mockDrivers } from "@/legacy/mock-data";
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TOOLTIP = {
  backgroundColor: "var(--app-surface)",
  border: "1px solid var(--app-border)",
  borderRadius: "8px",
  fontSize: "12px",
  color: "var(--app-text)",
};
const TICK = { fill: "var(--app-text-muted)", fontSize: 11 };
const TICK_SM = { fill: "var(--app-text-muted)", fontSize: 10 };

const reports = [
  { id:"R001", name:"Vehicle Utilization Report",  category:"Fleet",      period:"May 2026", status:"ready",      size:"2.4 MB" },
  { id:"R002", name:"Driver Performance Summary",  category:"HR",         period:"May 2026", status:"ready",      size:"1.8 MB" },
  { id:"R003", name:"GST Monthly Report",          category:"Finance",    period:"Apr 2026", status:"ready",      size:"3.1 MB" },
  { id:"R004", name:"Fuel Efficiency Analysis",    category:"Fuel",       period:"May 2026", status:"generating", size:"--" },
  { id:"R005", name:"Trip Profitability Report",   category:"Finance",    period:"May 2026", status:"ready",      size:"4.2 MB" },
  { id:"R006", name:"Delay & SLA Breach Report",   category:"Operations", period:"May 2026", status:"ready",      size:"1.2 MB" },
];

const branchRevenue = mockBranches.map(b=>({ name:b.name.split(" ")[0], revenue:Math.round(b.revenue/100000) }));
const monthlyProfit = mockRevenueData.map(d=>({ ...d, margin:Math.round((d.profit/d.revenue)*100) }));
const driverDist = [
  { name:"Excellent (90+)", value:42, color:"#10b981" },
  { name:"Good (75-90)",    value:65, color:"#3b82f6" },
  { name:"Average (60-75)", value:28, color:"#f59e0b" },
  { name:"Poor (<60)",      value:8,  color:"#ef4444" },
];

export default function ReportsPage() {
  return (
    <div className="flex flex-col h-full">
      <TopBar title="Reports & Analytics" subtitle="Business intelligence & insights" />

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Charts 2×2 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Monthly Revenue */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-3">Monthly Revenue Trend</h3>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={mockRevenueData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                  <XAxis dataKey="month" tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis tick={TICK_SM} axisLine={false} tickLine={false} tickFormatter={v=>`₹${(v/100000).toFixed(0)}L`} />
                  <Tooltip contentStyle={TOOLTIP} formatter={(v:any)=>[`₹${(Number(v)/100000).toFixed(1)}L`]} />
                  <Bar dataKey="revenue" name="Revenue" fill="#3b82f6" radius={[4,4,0,0]} />
                  <Bar dataKey="profit"  name="Profit"  fill="#10b981" radius={[4,4,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Branch Revenue */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-3">Branch-wise Revenue (₹L)</h3>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={branchRevenue} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" horizontal={false} />
                  <XAxis type="number" tick={TICK_SM} axisLine={false} tickLine={false} tickFormatter={v=>`₹${v}L`} />
                  <YAxis type="category" dataKey="name" tick={TICK} axisLine={false} tickLine={false} width={65} />
                  <Tooltip contentStyle={TOOLTIP} formatter={(v:any)=>[`₹${v}L`]} />
                  <Bar dataKey="revenue" name="Revenue" fill="#8b5cf6" radius={[0,4,4,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Profit Margin */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-3">Profit Margin Trend (%)</h3>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={monthlyProfit}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                  <XAxis dataKey="month" tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis tick={TICK_SM} axisLine={false} tickLine={false} tickFormatter={v=>`${v}%`} domain={[20,35]} />
                  <Tooltip contentStyle={TOOLTIP} formatter={(v:any)=>[`${v}%`, "Margin"]} />
                  <Line type="monotone" dataKey="margin" name="Margin" stroke="#10b981" strokeWidth={2.5} dot={{fill:"#10b981",r:4}} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Driver Distribution */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-3">Driver Performance Distribution</h3>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={driverDist} cx="50%" cy="50%" outerRadius={70} dataKey="value">
                    {driverDist.map((e,i)=><Cell key={i} fill={e.color} />)}
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP} />
                  <Legend wrapperStyle={{fontSize:"11px",color:"var(--app-text-muted)"}} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Report Downloads */}
        <div className="app-card overflow-hidden">
          <div className="flex items-center justify-between p-4 border-b app-border">
            <h3 className="text-sm font-semibold app-text">Report Downloads</h3>
            <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7">
              <FileText className="w-3 h-3 mr-1" /> Generate Report
            </Button>
          </div>
          <div>
            {reports.map(report=>(
              <div key={report.id} className="flex items-center justify-between px-4 py-3 border-b app-border app-table-row transition-colors">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg app-surface-2 flex items-center justify-center">
                    <FileText className="w-4 h-4 text-blue-500" />
                  </div>
                  <div>
                    <p className="text-sm app-text">{report.name}</p>
                    <div className="flex items-center gap-2 text-xs app-text-faint">
                      <span>{report.category}</span>
                      <span>·</span>
                      <span>{report.period}</span>
                      {report.size!=="--" && <><span>·</span><span>{report.size}</span></>}
                    </div>
                  </div>
                </div>
                <div>
                  {report.status==="generating" ? (
                    <span className="text-xs text-amber-500 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full animate-pulse">
                      Generating...
                    </span>
                  ) : (
                    <Button size="sm" variant="outline" className="text-xs h-7">
                      <Download className="w-3 h-3 mr-1" /> Download
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
