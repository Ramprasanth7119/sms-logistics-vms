"use client";

import { useState } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { mockDrivers } from "@/legacy/mock-data";
import { motion } from "framer-motion";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Users, Search, Star, Truck, TrendingUp, AlertTriangle,
  CheckCircle2, Clock, Plus, Wallet, Award, Activity, X,
  Phone, MapPin, User,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { RadialBarChart, RadialBar, ResponsiveContainer } from "recharts";
import { toast } from "sonner";

const statusColors: Record<string, string> = {
  "On Trip":   "text-blue-400 bg-blue-500/15 border-blue-500/30",
  "Available": "text-emerald-400 bg-emerald-500/15 border-emerald-500/30",
  "On Leave":  "text-slate-400 bg-slate-500/15 border-slate-500/30",
  "Off Duty":  "text-slate-500 bg-slate-700/30 border-slate-700",
};

const BRANCHES = ["Mumbai Central", "Pune", "Bangalore", "Delhi", "Chennai", "Ahmedabad", "Hyderabad", "Kolkata"];
const STATUSES  = ["Available", "On Leave", "Off Duty"];

type DriverForm = {
  name: string; phone: string; license: string; licenseExpiry: string;
  age: string; experience: string; branch: string; status: string;
  address: string; emergencyContact: string; monthlyEarning: string;
};

const EMPTY_FORM: DriverForm = {
  name: "", phone: "", license: "", licenseExpiry: "",
  age: "", experience: "", branch: "", status: "Available",
  address: "", emergencyContact: "", monthlyEarning: "",
};

export default function DriversPage() {
  const [drivers, setDrivers] = useState(mockDrivers);
  const [search, setSearch]   = useState("");
  const [selected, setSelected] = useState<string | null>("DR001");
  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm]   = useState<DriverForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<DriverForm>>({});

  const filtered = drivers.filter(d =>
    d.name.toLowerCase().includes(search.toLowerCase()) ||
    d.phone.includes(search)
  );

  const selectedDriver = drivers.find(d => d.id === selected);

  const validate = (): boolean => {
    const e: Partial<DriverForm> = {};
    if (!form.name.trim())    e.name    = "Full name is required";
    if (!form.phone.trim())   e.phone   = "Phone number is required";
    else if (!/^\+?[\d\s-]{10,14}$/.test(form.phone)) e.phone = "Invalid phone number";
    if (!form.license.trim()) e.license = "License number is required";
    if (!form.licenseExpiry)  e.licenseExpiry = "License expiry is required";
    if (!form.age || isNaN(Number(form.age)) || Number(form.age) < 18 || Number(form.age) > 70)
      e.age = "Valid age between 18–70 required";
    if (!form.experience || isNaN(Number(form.experience)))
      e.experience = "Experience in years required";
    if (!form.branch)  e.branch  = "Select a branch";
    if (!form.address.trim()) e.address = "Address is required";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    const newDriver = {
      id: `DR${String(drivers.length + 1).padStart(3, "0")}`,
      name: form.name.trim(),
      phone: form.phone.trim(),
      license: form.license.trim().toUpperCase(),
      licenseExpiry: form.licenseExpiry,
      age: parseInt(form.age),
      experience: parseInt(form.experience),
      status: form.status,
      currentVehicle: null,
      currentTripId: null,
      rating: 0,
      totalTrips: 0,
      onTimeDelivery: 100,
      branch: form.branch,
      joinDate: new Date().toISOString().split("T")[0],
      address: form.address.trim(),
      emergencyContact: form.emergencyContact.trim(),
      walletBalance: 0,
      monthlyEarning: parseInt(form.monthlyEarning) || 0,
      penaltyAmount: 0,
      attendance: 100,
      fuelEfficiency: 4.0,
      speedViolations: 0,
      documents: { aadhar: "verified", license: "verified", pcc: "verified", medicalCert: "valid" },
      performanceScore: 80,
      avatar: null,
    };
    setDrivers(prev => [newDriver as any, ...prev]);
    toast.success(`Driver ${newDriver.name} added successfully!`, {
      description: `Assigned to ${form.branch} branch`,
    });
    setSelected(newDriver.id);
    setShowAddModal(false);
    setForm(EMPTY_FORM);
    setErrors({});
  };

  const field = (key: keyof DriverForm) => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setForm(p => ({ ...p, [key]: e.target.value }));
      if (errors[key]) setErrors(p => ({ ...p, [key]: undefined }));
    },
  });

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Driver Management" subtitle={`${drivers.length} drivers registered`} />

      {/* Stats */}
      <div className="px-6 py-3 app-topbar grid grid-cols-5 gap-4 shrink-0">
        {[
          { label: "Total Drivers", value: "143", icon: Users, color: "text-slate-300" },
          { label: "On Trip",       value: "54",  icon: Truck, color: "text-blue-400" },
          { label: "Available",     value: "44",  icon: CheckCircle2, color: "text-emerald-400" },
          { label: "On Leave",      value: "12",  icon: Clock, color: "text-amber-400" },
          { label: "Avg Rating",    value: "4.6★", icon: Star, color: "text-yellow-400" },
        ].map(stat => (
          <div key={stat.label} className="flex items-center gap-2">
            <stat.icon className={cn("w-4 h-4", stat.color)} />
            <div>
              <p className={cn("text-lg font-bold", stat.color)}>{stat.value}</p>
              <p className="text-xs text-slate-500">{stat.label}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="flex-1 overflow-hidden flex">
        {/* Driver List */}
        <div className="w-80 overflow-y-auto shrink-0 app-surface border-r flex flex-col">
          <div className="p-3 border-b app-border space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 app-text-faint" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search drivers..."
                className="pl-9 text-sm"
              />
            </div>
            <Button
              size="sm"
              onClick={() => setShowAddModal(true)}
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" /> Add New Driver
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y app-divider">
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 app-text-faint">
                <User className="w-8 h-8 mb-2 opacity-30" />
                <p className="text-xs">No drivers found</p>
              </div>
            ) : filtered.map(driver => (
              <button
                key={driver.id}
                onClick={() => setSelected(driver.id)}
                className={cn(
                  "w-full text-left p-3.5 transition-all hover:app-surface-2",
                  selected === driver.id && "app-surface-2 border-l-2 border-blue-500"
                )}
              >
                <div className="flex items-center gap-3">
                  <div className="relative shrink-0">
                    <div className="w-11 h-11 rounded-full bg-gradient-to-br from-slate-500 to-slate-600 dark:from-slate-700 dark:to-slate-800 flex items-center justify-center text-sm font-bold text-white">
                      {driver.name.split(" ").map((n: string) => n[0]).join("")}
                    </div>
                    <div className={cn(
                      "absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900",
                      driver.status === "On Trip" ? "bg-blue-400" :
                      driver.status === "Available" ? "bg-emerald-400" : "bg-slate-500"
                    )} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium app-text truncate">{driver.name}</p>
                    <p className="text-xs app-text-faint">{driver.phone}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-xs text-yellow-400">★ {driver.rating || "New"}</span>
                      <span className="text-xs text-slate-600">·</span>
                      <span className={cn("text-xs",
                        driver.status === "On Trip" ? "text-blue-400" :
                        driver.status === "Available" ? "text-emerald-400" : "text-slate-500"
                      )}>
                        {driver.status}
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-semibold app-text">{driver.performanceScore}</p>
                    <p className="text-xs app-text-faint">Score</p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Driver Detail */}
        {selectedDriver ? (
          <motion.div
            key={selectedDriver.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex-1 overflow-y-auto p-6 space-y-5"
          >
            {/* Profile Header */}
            <div className="app-card rounded-2xl p-5">
              <div className="flex items-start gap-5">
                <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-600 to-violet-600 flex items-center justify-center text-2xl font-bold text-white shrink-0">
                  {selectedDriver.name.split(" ").map((n: string) => n[0]).join("")}
                </div>
                <div className="flex-1">
                  <div className="flex items-start justify-between">
                    <div>
                      <h2 className="text-xl font-bold app-text">{selectedDriver.name}</h2>
                      <p className="app-text-muted text-sm">{selectedDriver.phone} · {selectedDriver.branch}</p>
                      <div className="flex items-center gap-2 mt-1">
                        <div className="flex items-center gap-1">
                          {[1,2,3,4,5].map(s => (
                            <Star key={s} className={cn("w-4 h-4", s <= Math.round(selectedDriver.rating) ? "text-yellow-400 fill-yellow-400" : "text-slate-700")} />
                          ))}
                        </div>
                        <span className="text-sm font-medium app-text">{selectedDriver.rating || "New"}</span>
                      </div>
                    </div>
                    <div className={cn("border rounded-full px-3 py-1 text-xs font-medium", statusColors[selectedDriver.status] || "text-slate-400 bg-slate-800 border-slate-700")}>
                      {selectedDriver.status}
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-3 mt-4">
                    {[
                      { label: "Total Trips", value: selectedDriver.totalTrips.toLocaleString(), icon: Truck,       color: "text-blue-400" },
                      { label: "On-Time",     value: `${selectedDriver.onTimeDelivery}%`,         icon: CheckCircle2, color: "text-emerald-400" },
                      { label: "Experience",  value: `${selectedDriver.experience}yr`,             icon: Award,        color: "text-violet-400" },
                      { label: "Attendance",  value: `${selectedDriver.attendance}%`,             icon: Activity,     color: "text-amber-400" },
                    ].map(stat => (
                      <div key={stat.label} className="app-surface-2 rounded-xl p-3 text-center">
                        <stat.icon className={cn("w-4 h-4 mx-auto mb-1", stat.color)} />
                        <p className="text-sm font-bold app-text">{stat.value}</p>
                        <p className="text-xs app-text-faint">{stat.label}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              {/* Performance Score */}
              <div className="bg-slate-900/80 dark:bg-slate-900/80 border border-slate-700/50 rounded-xl p-4">
                <p className="text-sm font-medium text-slate-300 mb-3">Performance Score</p>
                <div className="flex items-center gap-4">
                  <div className="relative w-24 h-24 shrink-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <RadialBarChart innerRadius="60%" outerRadius="100%" data={[{ value: selectedDriver.performanceScore, fill: "#3b82f6" }]} startAngle={90} endAngle={-270}>
                        <RadialBar background dataKey="value" />
                      </RadialBarChart>
                    </ResponsiveContainer>
                    <div className="absolute inset-0 flex items-center justify-center">
                      <span className="text-xl font-bold text-white">{selectedDriver.performanceScore}</span>
                    </div>
                  </div>
                  <div className="space-y-2 flex-1">
                    {[
                      { label: "Fuel Efficiency",  value: selectedDriver.fuelEfficiency * 20, display: `${selectedDriver.fuelEfficiency} km/L` },
                      { label: "Speed Compliance", value: Math.max(0, 100 - selectedDriver.speedViolations * 5), display: `${selectedDriver.speedViolations} violations` },
                      { label: "On-Time",          value: selectedDriver.onTimeDelivery, display: `${selectedDriver.onTimeDelivery}%` },
                    ].map(item => (
                      <div key={item.label}>
                        <div className="flex justify-between text-xs mb-0.5">
                          <span className="text-slate-500">{item.label}</span>
                          <span className="text-slate-300">{item.display}</span>
                        </div>
                        <Progress value={Math.min(100, item.value)} className="h-1.5" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Wallet */}
              <div className="bg-slate-900/80 dark:bg-slate-900/80 border border-slate-700/50 rounded-xl p-4">
                <p className="text-sm font-medium text-slate-300 mb-3">Driver Wallet</p>
                <div className="bg-gradient-to-br from-blue-600/20 to-violet-600/20 border border-blue-500/20 rounded-xl p-3 mb-3">
                  <p className="text-xs text-slate-400">Available Balance</p>
                  <p className="text-2xl font-bold text-white">₹{selectedDriver.walletBalance.toLocaleString("en-IN")}</p>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Monthly Earning</span>
                    <span className="text-emerald-400 font-medium">₹{selectedDriver.monthlyEarning.toLocaleString("en-IN")}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Penalties</span>
                    <span className={selectedDriver.penaltyAmount > 0 ? "text-red-400 font-medium" : "text-slate-500"}>
                      {selectedDriver.penaltyAmount > 0 ? `-₹${selectedDriver.penaltyAmount.toLocaleString("en-IN")}` : "None"}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Documents */}
            <div className="bg-slate-900/80 dark:bg-slate-900/80 border border-slate-700/50 rounded-xl p-4">
              <p className="text-sm font-medium text-slate-300 mb-3">Documents & Compliance</p>
              <div className="grid grid-cols-2 gap-3">
                {[
                  { key: "aadhar",      label: "Aadhaar Card" },
                  { key: "license",     label: "Driving License" },
                  { key: "pcc",         label: "Police Clearance" },
                  { key: "medicalCert", label: "Medical Certificate" },
                ].map(doc => {
                  const status = selectedDriver.documents[doc.key as keyof typeof selectedDriver.documents];
                  return (
                    <div key={doc.key} className="flex items-center justify-between bg-slate-800/50 rounded-lg p-2.5">
                      <span className="text-xs text-slate-400">{doc.label}</span>
                      <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full",
                        status === "verified"      ? "bg-emerald-500/20 text-emerald-400" :
                        status === "valid"         ? "bg-blue-500/20 text-blue-400" :
                        status === "expiring-soon" ? "bg-amber-500/20 text-amber-400" :
                        "bg-red-500/20 text-red-400"
                      )}>
                        {status === "verified" ? "✓ Verified" : status === "valid" ? "✓ Valid" : status === "expiring-soon" ? "⚠ Expiring" : "✗ Expired"}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                <div className="flex justify-between bg-slate-800/30 rounded-lg p-2">
                  <span className="text-slate-500">License No</span>
                  <span className="text-slate-300">{selectedDriver.license}</span>
                </div>
                <div className="flex justify-between bg-slate-800/30 rounded-lg p-2">
                  <span className="text-slate-500">Expires</span>
                  <span className="text-slate-300">{new Date(selectedDriver.licenseExpiry).toLocaleDateString("en-IN")}</span>
                </div>
              </div>
            </div>
          </motion.div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center app-text-faint gap-3">
            <User className="w-14 h-14 opacity-20" />
            <p className="text-sm">Select a driver to view details</p>
            <Button size="sm" onClick={() => setShowAddModal(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs">
              <Plus className="w-3.5 h-3.5 mr-1.5" /> Add New Driver
            </Button>
          </div>
        )}
      </div>

      {/* ── Add Driver Modal ── */}
      <Dialog open={showAddModal} onOpenChange={open => { setShowAddModal(open); if (!open) { setForm(EMPTY_FORM); setErrors({}); } }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto app-surface">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg app-text">
              <div className="w-8 h-8 rounded-lg bg-emerald-600/20 flex items-center justify-center">
                <User className="w-4 h-4 text-emerald-400" />
              </div>
              Add New Driver
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-5 py-2">
            {/* Personal Info */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">Personal Information</p>
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <Label className="text-xs app-text-muted mb-1.5 block">Full Name <span className="text-red-400">*</span></Label>
                  <Input {...field("name")} placeholder="e.g. Ramesh Kumar" className={cn(errors.name && "border-red-500")} />
                  {errors.name && <p className="text-xs text-red-400 mt-1">{errors.name}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Phone Number <span className="text-red-400">*</span></Label>
                  <Input {...field("phone")} placeholder="+91 98765 43210" className={cn(errors.phone && "border-red-500")} />
                  {errors.phone && <p className="text-xs text-red-400 mt-1">{errors.phone}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Age <span className="text-red-400">*</span></Label>
                  <Input {...field("age")} type="number" min="18" max="70" placeholder="e.g. 35" className={cn(errors.age && "border-red-500")} />
                  {errors.age && <p className="text-xs text-red-400 mt-1">{errors.age}</p>}
                </div>

                <div className="col-span-2">
                  <Label className="text-xs app-text-muted mb-1.5 block">Home Address <span className="text-red-400">*</span></Label>
                  <Input {...field("address")} placeholder="Full address with city and PIN code" className={cn(errors.address && "border-red-500")} />
                  {errors.address && <p className="text-xs text-red-400 mt-1">{errors.address}</p>}
                </div>

                <div className="col-span-2">
                  <Label className="text-xs app-text-muted mb-1.5 block">Emergency Contact</Label>
                  <Input {...field("emergencyContact")} placeholder="Name - +91 XXXXX XXXXX" />
                </div>
              </div>
            </div>

            {/* License & Experience */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">License & Experience</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Driving License No. <span className="text-red-400">*</span></Label>
                  <Input {...field("license")} placeholder="e.g. MH0120230012345" className={cn("uppercase", errors.license && "border-red-500")} />
                  {errors.license && <p className="text-xs text-red-400 mt-1">{errors.license}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">License Expiry <span className="text-red-400">*</span></Label>
                  <Input type="date" {...field("licenseExpiry")} className={cn(errors.licenseExpiry && "border-red-500")} />
                  {errors.licenseExpiry && <p className="text-xs text-red-400 mt-1">{errors.licenseExpiry}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Experience (years) <span className="text-red-400">*</span></Label>
                  <Input {...field("experience")} type="number" min="0" max="50" placeholder="e.g. 5" className={cn(errors.experience && "border-red-500")} />
                  {errors.experience && <p className="text-xs text-red-400 mt-1">{errors.experience}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Monthly Earning (₹)</Label>
                  <Input {...field("monthlyEarning")} type="number" placeholder="e.g. 25000" />
                </div>
              </div>
            </div>

            {/* Assignment */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">Assignment</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Branch <span className="text-red-400">*</span></Label>
                  <Select value={form.branch} onValueChange={v => { setForm(p => ({ ...p, branch: v ?? "" })); setErrors(p => ({ ...p, branch: undefined })); }}>
                    <SelectTrigger className={cn(errors.branch && "border-red-500")}>
                      <SelectValue placeholder="Select branch" />
                    </SelectTrigger>
                    <SelectContent>
                      {BRANCHES.map(b => <SelectItem key={b} value={b}>{b}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.branch && <p className="text-xs text-red-400 mt-1">{errors.branch}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Initial Status</Label>
                  <Select value={form.status} onValueChange={v => setForm(p => ({ ...p, status: v ?? "" }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setShowAddModal(false); setForm(EMPTY_FORM); setErrors({}); }}>
              Cancel
            </Button>
            <Button onClick={handleSubmit} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <Plus className="w-4 h-4 mr-1.5" /> Register Driver
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
