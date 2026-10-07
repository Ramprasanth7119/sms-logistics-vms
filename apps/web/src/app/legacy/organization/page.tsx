"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { mockBranches } from "@/legacy/mock-data";
import { Building2, Users, Truck, Route, IndianRupee, MapPin, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

const orgData = {
  name: "V One Logistics Pvt Ltd",
  gstin: "27AABCV1234R1Z5",
  pan: "AABCV1234R",
  address: "Plot 45, MIDC Andheri East, Mumbai - 400093",
  phone: "+91 22 1234 5678",
  email: "admin@vonelogistics.in",
  website: "www.vonelogistics.in",
  established: "2010",
  branches: 6,
  totalVehicles: 127,
  totalDrivers: 143,
  totalEmployees: 312,
};

export default function OrganizationPage() {
  return (
    <div className="flex flex-col h-full">
      <TopBar title="Organization Management" subtitle="Company structure & branches" />

      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {/* Company Profile */}
        <div className="app-card rounded-2xl p-5">
          <div className="flex items-start gap-5">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center text-white font-bold text-2xl shrink-0">
              V1
            </div>
            <div className="flex-1">
              <h2 className="text-xl font-bold app-text">{orgData.name}</h2>
              <p className="app-text-muted text-sm mt-0.5">{orgData.address}</p>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
                {[
                  { label: "GSTIN", value: orgData.gstin },
                  { label: "PAN", value: orgData.pan },
                  { label: "Phone", value: orgData.phone },
                  { label: "Est.", value: orgData.established },
                ].map(item => (
                  <div key={item.label} className="app-surface-2 rounded-lg p-2.5">
                    <p className="text-xs app-text-faint">{item.label}</p>
                    <p className="text-xs font-medium app-text mt-0.5">{item.value}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-center shrink-0">
              {[
                { label: "Branches", value: orgData.branches, color: "text-blue-400" },
                { label: "Vehicles", value: orgData.totalVehicles, color: "text-violet-400" },
                { label: "Drivers", value: orgData.totalDrivers, color: "text-emerald-400" },
                { label: "Employees", value: orgData.totalEmployees, color: "text-amber-400" },
              ].map(stat => (
                <div key={stat.label} className="app-surface-2 rounded-xl p-3">
                  <p className={cn("text-xl font-bold", stat.color)}>{stat.value}</p>
                  <p className="text-xs app-text-faint">{stat.label}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Branches */}
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold app-text">Branch Offices</h3>
          <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7">
            <Plus className="w-3 h-3 mr-1" /> Add Branch
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {mockBranches.map((branch, i) => (
            <motion.div
              key={branch.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.08 }}
              className="app-card p-4 hover:border-blue-500/30 transition-colors cursor-pointer"
            >
              <div className="flex items-start gap-3 mb-3">
                <div className="w-10 h-10 rounded-xl bg-blue-500/20 flex items-center justify-center shrink-0">
                  <Building2 className="w-5 h-5 text-blue-400" />
                </div>
                <div>
                  <p className="text-sm font-bold app-text">{branch.name}</p>
                  <p className="text-xs app-text-faint">{branch.manager}</p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="app-surface-2 rounded-lg p-2">
                  <Truck className="w-3.5 h-3.5 text-blue-500 mx-auto mb-0.5" />
                  <p className="text-sm font-bold app-text">{branch.vehicles}</p>
                  <p className="text-xs app-text-faint">Vehicles</p>
                </div>
                <div className="app-surface-2 rounded-lg p-2">
                  <Users className="w-3.5 h-3.5 text-violet-500 mx-auto mb-0.5" />
                  <p className="text-sm font-bold app-text">{branch.drivers}</p>
                  <p className="text-xs app-text-faint">Drivers</p>
                </div>
                <div className="app-surface-2 rounded-lg p-2">
                  <Route className="w-3.5 h-3.5 text-emerald-500 mx-auto mb-0.5" />
                  <p className="text-sm font-bold app-text">{branch.activeTrips}</p>
                  <p className="text-xs app-text-faint">Active</p>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t app-border flex justify-between text-xs">
                <span className="app-text-faint">Monthly Revenue</span>
                <span className="text-emerald-400 font-semibold">₹{(branch.revenue / 100000).toFixed(1)}L</span>
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}

