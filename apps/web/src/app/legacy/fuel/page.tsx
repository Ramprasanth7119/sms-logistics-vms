"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { mockFuelData, mockVehicles } from "@/legacy/mock-data";
import {
  ComposedChart, Bar, Line, BarChart, XAxis, YAxis,
  CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import { Fuel, TrendingDown, AlertTriangle, Zap, Plus, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

const TOOLTIP_STYLE = {
  backgroundColor: "var(--app-surface)",
  border: "1px solid var(--app-border)",
  borderRadius: "8px",
  fontSize: "12px",
  color: "var(--app-text)",
};

const fuelEntries = [
  { id:"FE001", vehicle:"MH12AB1234", driver:"Rajesh Kumar",  date:"2026-05-11", station:"HPCL Khopoli", liters:120, rate:100.5, amount:12060,  mileage:4.1, type:"Full" },
  { id:"FE002", vehicle:"KA01EF9012", driver:"Mohan Nair",    date:"2026-05-11", station:"IOC Hosur",    liters:200, rate:101.2, amount:20240,  mileage:4.6, type:"Full" },
  { id:"FE003", vehicle:"GJ01IJ7890", driver:"Vikram Shah",   date:"2026-05-10", station:"BPCL Rajkot",  liters:350, rate:99.8,  amount:34930,  mileage:3.8, type:"Full" },
  { id:"FE004", vehicle:"MH04CD5678", driver:"Suresh Patil",  date:"2026-05-10", station:"HPCL Vashi",   liters:80,  rate:100.5, amount:8040,   mileage:4.2, type:"Partial" },
];

const theftAlerts = [
  { vehicle:"DL03GH3456", date:"2026-05-10", expected:45, actual:31, variance:14, severity:"High" },
  { vehicle:"MH04CD5678", date:"2026-05-09", expected:38, actual:30, variance:8,  severity:"Medium" },
];

const efficiencyData = mockVehicles.slice(0,6).map((v,i)=>({
  reg: v.regNumber.slice(-6),
  mileage: parseFloat((3.8 + (i * 0.14)).toFixed(2)),
}));

export default function FuelPage() {
  return (
    <div className="flex flex-col h-full">
      <TopBar title="Fuel Management" subtitle="Consumption tracking, efficiency & theft detection" />

      {/* KPIs */}
      <div className="px-6 py-3 app-topbar grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4 shrink-0">
        {[
          { label:"Today's Consumption", value:"1,850 L",  icon:Fuel,          color:"text-orange-400" },
          { label:"Today's Cost",        value:"₹1.85L",   icon:Zap,           color:"text-amber-400" },
          { label:"Avg Efficiency",      value:"4.1 km/L", icon:TrendingDown,  color:"text-emerald-400" },
          { label:"Monthly Spend",       value:"₹45.2L",   icon:Fuel,          color:"text-blue-400" },
          { label:"Theft Alerts",        value:"2",         icon:AlertTriangle, color:"text-red-400" },
        ].map(kpi=>(
          <div key={kpi.label} className="flex items-center gap-2">
            <kpi.icon className={cn("w-5 h-5 shrink-0", kpi.color)} />
            <div>
              <p className={cn("text-base font-bold", kpi.color)}>{kpi.value}</p>
              <p className="text-xs app-text-faint">{kpi.label}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="app-card p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold app-text">7-Day Fuel Trend</h3>
              <div className="flex items-center gap-3 text-xs app-text-muted">
                <span className="flex items-center gap-1"><span className="w-3 h-2 bg-orange-400 rounded-sm inline-block"/>L consumed</span>
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-cyan-400 inline-block"/>km/L</span>
              </div>
            </div>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={mockFuelData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                  <XAxis dataKey="date" tick={{fill:"var(--app-text-muted)",fontSize:11}} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="l" tick={{fill:"var(--app-text-muted)",fontSize:10}} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="r" orientation="right" domain={[3.5,5]} tick={{fill:"var(--app-text-muted)",fontSize:10}} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar yAxisId="l" dataKey="consumption" name="Consumption (L)" fill="#f97316" fillOpacity={0.85} radius={[4,4,0,0]} />
                  <Line yAxisId="r" type="monotone" dataKey="efficiency" name="km/L" stroke="#22d3ee" strokeWidth={2} dot={{fill:"#22d3ee",r:3}} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-3">Vehicle Fuel Efficiency</h3>
            <div className="chart-container" style={{height:200}}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={efficiencyData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                  <XAxis dataKey="reg" tick={{fill:"var(--app-text-muted)",fontSize:11}} axisLine={false} tickLine={false} />
                  <YAxis tick={{fill:"var(--app-text-muted)",fontSize:10}} axisLine={false} tickLine={false} domain={[3,5.5]} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v:any)=>[`${Number(v).toFixed(2)} km/L`]} />
                  <Bar dataKey="mileage" name="Efficiency" fill="#3b82f6" radius={[4,4,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Theft Alerts */}
        <div className="bg-red-500/10 border border-red-500/25 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-3">
            <AlertTriangle className="w-4 h-4 text-red-500" />
            <h3 className="text-sm font-semibold text-red-500">Fuel Theft Alerts (AI Detected)</h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {theftAlerts.map(a=>(
              <div key={a.vehicle} className="app-surface-2 rounded-lg p-3 text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="font-semibold app-text">{a.vehicle}</span>
                  <span className={cn("px-2 py-0.5 rounded-full font-medium", a.severity==="High"?"bg-red-500/20 text-red-500":"bg-amber-500/20 text-amber-500")}>{a.severity}</span>
                </div>
                <div className="flex justify-between"><span className="app-text-faint">Expected</span><span className="app-text">{a.expected} L</span></div>
                <div className="flex justify-between"><span className="app-text-faint">Actual</span><span className="text-red-500">{a.actual} L</span></div>
                <div className="flex justify-between"><span className="app-text-faint">Variance</span><span className="text-red-500 font-bold">{a.variance} L missing</span></div>
                <div className="flex justify-between"><span className="app-text-faint">Date</span><span className="app-text-muted">{a.date}</span></div>
              </div>
            ))}
          </div>
        </div>

        {/* Fuel Table */}
        <div className="app-card overflow-hidden">
          <div className="flex items-center justify-between p-4 border-b app-border">
            <h3 className="text-sm font-semibold app-text">Recent Fuel Entries</h3>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="text-xs h-7"><Download className="w-3 h-3 mr-1"/>Export</Button>
              <Button size="sm" className="text-xs bg-blue-600 hover:bg-blue-700 text-white h-7"><Plus className="w-3 h-3 mr-1"/>Add Entry</Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b app-border">
                  {["Vehicle","Driver","Date","Station","Liters","Rate","Amount","Mileage","Type"].map(h=>(
                    <th key={h} className="text-left py-2.5 px-4 text-xs font-medium app-text-faint whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fuelEntries.map(e=>(
                  <tr key={e.id} className="border-b app-border app-table-row transition-colors">
                    <td className="py-3 px-4 text-xs font-medium app-text">{e.vehicle}</td>
                    <td className="py-3 px-4 text-xs app-text-muted">{e.driver}</td>
                    <td className="py-3 px-4 text-xs app-text-muted">{e.date}</td>
                    <td className="py-3 px-4 text-xs app-text-muted">{e.station}</td>
                    <td className="py-3 px-4 text-xs font-medium text-orange-500">{e.liters} L</td>
                    <td className="py-3 px-4 text-xs app-text-muted">₹{e.rate}</td>
                    <td className="py-3 px-4 text-xs font-medium text-emerald-600 dark:text-emerald-400">₹{e.amount.toLocaleString("en-IN")}</td>
                    <td className="py-3 px-4 text-xs text-blue-600 dark:text-blue-400">{e.mileage} km/L</td>
                    <td className="py-3 px-4">
                      <span className={cn("text-xs px-2 py-0.5 rounded-full", e.type==="Full"?"bg-emerald-500/15 text-emerald-600 dark:text-emerald-400":"bg-amber-500/15 text-amber-600 dark:text-amber-400")}>{e.type}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
