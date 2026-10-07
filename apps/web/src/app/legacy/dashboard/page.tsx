"use client";

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { TopBar } from "@/legacy/components/layout/topbar";
import { KPICard } from "@/legacy/components/dashboard/kpi-card";
import { RevenueChart } from "@/legacy/components/dashboard/revenue-chart";
import { FleetStatusChart } from "@/legacy/components/dashboard/fleet-status-chart";
import { LiveAlerts } from "@/legacy/components/dashboard/live-alerts";
import { ActiveTripsTable } from "@/legacy/components/dashboard/active-trips-table";
import { FuelChart } from "@/legacy/components/dashboard/fuel-chart";
import { BranchPerformance } from "@/legacy/components/dashboard/branch-performance";
import { mockDashboardStats, mockRevenueData, mockAlerts, mockTrips } from "@/legacy/mock-data";
import {
  Truck, Route, IndianRupee, Users,
  Fuel, TrendingUp, AlertTriangle, BarChart3,
} from "lucide-react";

const kpis = [
  { title:"Total Vehicles",   key:"totalVehicles",       sub:"89 Active Today",             icon:Truck,         trend:"+5",  trendUp:true,  color:"blue"    as const, detail:"54 On Trip · 35 Idle · 8 Maintenance" },
  { title:"Active Trips",     key:"activeTrips",         sub:"23 Delivered Today",           icon:Route,         trend:"+8",  trendUp:true,  color:"violet"  as const, detail:"7 Delayed · 2 Near Dest" },
  { title:"Revenue Today",    key:"todayRevenue",        sub:"Monthly ₹1.24Cr",             icon:IndianRupee,   trend:"+12%",trendUp:true,  color:"emerald" as const, detail:"Outstanding: ₹32.4L" },
  { title:"Active Drivers",   key:"activeDrivers",       sub:"98 On Duty",                  icon:Users,         trend:"+3",  trendUp:true,  color:"amber"   as const, detail:"54 On Trip · 44 Available" },
  { title:"Fuel Cost Today",  key:"fuelExpenseToday",    sub:"Today's Cost",                 icon:Fuel,          trend:"-3%", trendUp:false, color:"orange"  as const, detail:"Avg 4.1 km/L fleet efficiency" },
  { title:"On-Time %",        key:"onTimeDelivery",      sub:"Fleet OTD Performance",        icon:TrendingUp,    trend:"+2%", trendUp:true,  color:"cyan"    as const, detail:"7 trips delayed today" },
  { title:"Month Revenue",    key:"monthlyRevenue",      sub:"This Month",                   icon:BarChart3,     trend:"+18%",trendUp:true,  color:"green"   as const, detail:"Margin: 28.5%" },
  { title:"Delayed Trips",    key:"delayedTrips",        sub:"Requires Attention",           icon:AlertTriangle, trend:"-2",  trendUp:false, color:"red"     as const, detail:"2 Critical · 3 Warning · 1 Info" },
];

const formatValue = (key: string, val: any) => {
  if (key === "todayRevenue")     return `₹${(val/100000).toFixed(2)}L`;
  if (key === "monthlyRevenue")   return `₹${(val/100000).toFixed(1)}L`;
  if (key === "fuelExpenseToday") return `₹${(val/100000).toFixed(2)}L`;
  if (key === "onTimeDelivery")   return `${val}%`;
  if (key === "vehicleUtilization") return `${val}%`;
  return String(val);
};

export default function DashboardPage() {
  const stats = mockDashboardStats;
  const now = new Date();
  const subtitle = `${now.toLocaleDateString("en-IN",{weekday:"long",year:"numeric",month:"long",day:"numeric"})} · Last updated: just now`;

  const activeTrips = mockTrips
    .filter(t => t.status !== "Delivered" && t.status !== "Scheduled")
    .slice(0, 5)
    .map(t => ({
      id: t.id, lrNumber: t.lrNumber,
      vehicle: (t as any).vehicleReg || (t as any).vehicle || "",
      origin: typeof t.origin === "string" ? t.origin : (t.origin as any).name,
      destination: typeof t.destination === "string" ? t.destination : (t.destination as any).name,
      progress: (t as any).progress ?? 0,
      eta: new Date((t as any).estimatedArrival || Date.now()).toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"}),
      departure: new Date((t as any).departureTime || Date.now()).toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"}),
      status: t.status,
      alerts: Array.isArray(t.alerts) ? t.alerts.length : 0,
      remaining: `${(t as any).remainingDistance ?? 0} km`,
    }));

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Operations Dashboard" subtitle={subtitle} />

      <div className="flex-1 overflow-y-auto">
        <div className="p-5 space-y-5 max-w-[1600px] mx-auto">

          {/* KPI Cards */}
          <motion.div
            initial={{ opacity:0, y:16 }}
            animate={{ opacity:1, y:0 }}
            className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-4"
          >
            {kpis.map((k,i) => (
              <motion.div key={k.key} initial={{ opacity:0, y:16 }} animate={{ opacity:1, y:0 }} transition={{ delay: i*0.04 }}>
                <KPICard
                  title={k.title}
                  value={formatValue(k.key, stats[k.key as keyof typeof stats])}
                  sub={k.sub} icon={k.icon} trend={k.trend} trendUp={k.trendUp}
                  color={k.color} detail={k.detail}
                />
              </motion.div>
            ))}
          </motion.div>

          {/* Charts row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2">
              <RevenueChart data={mockRevenueData} />
            </div>
            <FleetStatusChart stats={stats} />
          </div>

          {/* Active Trips + Live Alerts */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2">
              <ActiveTripsTable trips={activeTrips} />
            </div>
            <LiveAlerts alerts={mockAlerts.slice(0,6)} />
          </div>

          {/* Bottom charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <FuelChart />
            <BranchPerformance />
          </div>

        </div>
      </div>
    </div>
  );
}
