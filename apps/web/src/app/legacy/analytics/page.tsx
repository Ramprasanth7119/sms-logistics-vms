"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { mockAIInsights, mockRevenueData, mockFuelData, mockBranches, mockDrivers } from "@/legacy/mock-data";
import { motion } from "framer-motion";
import {
  AreaChart, Area, BarChart, Bar, LineChart, Line, RadarChart, Radar,
  PolarGrid, PolarAngleAxis, ScatterChart, Scatter, XAxis, YAxis,
  CartesianGrid, Tooltip, ResponsiveContainer, Legend, Cell, PieChart, Pie
} from "recharts";
import { Brain, TrendingUp, AlertTriangle, Lightbulb, Target, Zap, Route, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const insightConfig = {
  maintenance: { icon: Settings, color: "text-orange-400", bg: "bg-orange-500/15 border-orange-500/30", label: "Predictive Maintenance" },
  fuel: { icon: Zap, color: "text-amber-400", bg: "bg-amber-500/15 border-amber-500/30", label: "Fuel Optimization" },
  route: { icon: Route, color: "text-blue-400", bg: "bg-blue-500/15 border-blue-500/30", label: "Route Optimization" },
  driver: { icon: Brain, color: "text-violet-400", bg: "bg-violet-500/15 border-violet-500/30", label: "Driver Analytics" },
  delivery: { icon: Target, color: "text-red-400", bg: "bg-red-500/15 border-red-500/30", label: "Delivery Prediction" },
};

const driverPerformanceData = mockDrivers.map(d => ({
  name: d.name.split(" ")[0],
  score: d.performanceScore,
  trips: d.totalTrips,
  otd: d.onTimeDelivery,
  fuel: d.fuelEfficiency,
}));

const radarData = [
  { metric: "OTD", fullMark: 100, value: 91 },
  { metric: "Fuel Eff", fullMark: 100, value: 82 },
  { metric: "Safety", fullMark: 100, value: 78 },
  { metric: "Utilization", fullMark: 100, value: 72 },
  { metric: "Customer Sat", fullMark: 100, value: 88 },
  { metric: "Revenue/km", fullMark: 100, value: 85 },
];

const predictiveData = [
  { day: "Mon", actual: 4850000, predicted: 4700000 },
  { day: "Tue", actual: 5200000, predicted: 5100000 },
  { day: "Wed", actual: 4900000, predicted: 5000000 },
  { day: "Thu", actual: 5400000, predicted: 5300000 },
  { day: "Fri", actual: 6100000, predicted: 5900000 },
  { day: "Sat", actual: 5800000, predicted: 5700000 },
  { day: "Sun", actual: null, predicted: 4200000 },
];

export default function AnalyticsPage() {
  return (
    <div className="flex flex-col h-full">
      <TopBar title="AI Analytics & Intelligence" subtitle="ML-powered logistics insights" />

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* AI Header */}
        <div className="bg-gradient-to-r from-blue-600/20 via-violet-600/10 to-cyan-600/20 border border-blue-500/30 rounded-2xl p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 flex items-center justify-center">
              <Brain className="w-5 h-5 text-blue-400" />
            </div>
            <div>
              <h2 className="text-lg font-bold app-text">AI Intelligence Center</h2>
              <p className="text-xs app-text-muted">Powered by ML models · 5 active insights</p>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-3 mt-3">
            {[
              { label: "Predictions Accuracy", value: "91.4%", icon: Target },
              { label: "Routes Optimized", value: "247", icon: Route },
              { label: "Fuel Saved (Ltr)", value: "4,820", icon: Zap },
              { label: "Cost Savings", value: "₹8.2L", icon: TrendingUp },
            ].map(stat => (
              <div key={stat.label} className="app-surface rounded-xl p-3 text-center">
                <stat.icon className="w-4 h-4 text-blue-400 mx-auto mb-1" />
                <p className="text-lg font-bold app-text">{stat.value}</p>
                <p className="text-xs app-text-faint">{stat.label}</p>
              </div>
            ))}
          </div>
        </div>

        {/* AI Insights */}
        <div>
          <h3 className="text-sm font-semibold app-text mb-3">Active AI Insights</h3>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {mockAIInsights.map((insight, i) => {
              const config = insightConfig[insight.type as keyof typeof insightConfig];
              const Icon = config.icon;
              return (
                <motion.div
                  key={insight.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.1 }}
                  className={cn("border rounded-xl p-4", config.bg)}
                >
                  <div className="flex items-start gap-3">
                    <div className={cn("w-9 h-9 rounded-xl flex items-center justify-center app-surface-2")}>
                      <Icon className={cn("w-4 h-4", config.color)} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <p className="text-xs font-semibold app-text-2">{config.label}</p>
                        <div className="flex items-center gap-1.5">
                          <div className="text-xs app-surface-2 rounded-full px-2 py-0.5 app-text-muted">
                            {insight.confidence}% confidence
                          </div>
                          <span className={cn(
                            "text-xs px-2 py-0.5 rounded-full font-medium",
                            insight.impact === "Critical" ? "bg-red-500/20 text-red-400" :
                            insight.impact === "High" ? "bg-orange-500/20 text-orange-400" :
                            "bg-blue-500/20 text-blue-400"
                          )}>
                            {insight.impact}
                          </span>
                        </div>
                      </div>
                      <p className="text-sm app-text mb-1">{insight.prediction}</p>
                      <p className="text-xs app-text-muted flex items-center gap-1">
                        <Lightbulb className="w-3 h-3 text-yellow-400 shrink-0" />
                        {insight.recommendation}
                      </p>
                      {insight.estimatedSaving && (
                        <p className="text-xs text-emerald-400 mt-1">Potential saving: ₹{insight.estimatedSaving.toLocaleString("en-IN")}</p>
                      )}
                      {insight.estimatedCost && (
                        <p className="text-xs text-blue-400 mt-1">Est. service cost: ₹{insight.estimatedCost.toLocaleString("en-IN")}</p>
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>

        {/* Charts Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Revenue Prediction */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-4">Revenue Prediction (This Week)</h3>
            <div className="chart-container" style={{height:220}}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={predictiveData}>
                  <defs>
                    <linearGradient id="actualGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="predictedGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#a855f7" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#a855f7" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                  <XAxis dataKey="day" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill:"var(--app-text-muted)", fontSize:10 }} axisLine={false} tickLine={false} tickFormatter={v=>`₹${(v/100000).toFixed(0)}L`} />
                  <Tooltip contentStyle={{ backgroundColor:"var(--app-surface)", border:"1px solid var(--app-border)", borderRadius:"8px", fontSize:"12px", color:"var(--app-text)" }}
                    formatter={(v, n) => [`₹${((Number(v) || 0) / 100000).toFixed(1)}L`, n as string]} />
                  <Area type="monotone" dataKey="actual" name="Actual" stroke="#3b82f6" fill="url(#actualGrad)" strokeWidth={2} connectNulls={false} />
                  <Area type="monotone" dataKey="predicted" name="AI Predicted" stroke="#a855f7" fill="url(#predictedGrad)" strokeWidth={2} strokeDasharray="5 3" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Fleet Performance Radar */}
          <div className="app-card p-5">
            <h3 className="text-sm font-semibold app-text mb-4">Fleet Performance Radar</h3>
            <div className="chart-container" style={{height:220}}>
              <ResponsiveContainer width="100%" height="100%">
                <RadarChart data={radarData}>
                  <PolarGrid stroke="var(--app-divider)" />
                  <PolarAngleAxis dataKey="metric" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} />
                  <Radar name="Fleet" dataKey="value" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.2} />
                </RadarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Driver Performance Chart */}
        <div className="app-card p-5">
          <h3 className="text-sm font-semibold app-text mb-4">Driver Performance Comparison</h3>
          <div className="chart-container" style={{height:240}}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={driverPerformanceData}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--app-divider)" />
                <XAxis dataKey="name" tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill:"var(--app-text-muted)", fontSize:11 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ backgroundColor:"var(--app-surface)", border:"1px solid var(--app-border)", borderRadius:"8px", fontSize:"12px", color:"var(--app-text)" }} />
                <Bar dataKey="score" name="Performance Score" fill="#3b82f6" radius={[4,4,0,0]} />
                <Bar dataKey="otd" name="On-Time %" fill="#10b981" radius={[4,4,0,0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}

