"use client";

import { useState } from "react";
import { TopBar } from "@/legacy/components/layout/topbar";
import { mockVehicles } from "@/legacy/mock-data";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Truck, Plus, Search, MapPin, Fuel, Gauge, Calendar, AlertTriangle,
  CheckCircle2, Settings, FileText, Navigation, TrendingUp, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const statusConfig: Record<string, { color: string; bg: string; dot: string }> = {
  "On Trip":     { color: "text-blue-400",    bg: "bg-blue-500/15 border-blue-500/30",    dot: "bg-blue-400" },
  "Idle":        { color: "text-amber-400",   bg: "bg-amber-500/15 border-amber-500/30",  dot: "bg-amber-400" },
  "Maintenance": { color: "text-red-400",     bg: "bg-red-500/15 border-red-500/30",      dot: "bg-red-400" },
  "Available":   { color: "text-emerald-400", bg: "bg-emerald-500/15 border-emerald-500/30", dot: "bg-emerald-400" },
};

const VEHICLE_TYPES = ["Heavy Truck", "Medium Truck", "Light Truck", "Container Truck", "Tanker", "Tipper", "Trailer", "Mini Truck"];
const FUEL_TYPES    = ["Diesel", "Petrol", "CNG", "LNG", "Electric", "Hybrid"];
const BRANCHES      = ["Mumbai Central", "Pune", "Bangalore", "Delhi", "Chennai", "Ahmedabad", "Hyderabad", "Kolkata"];
const GPS_DEVICES   = ["Teltonika FMB920", "Teltonika FMB140", "Concox GT06N", "Ruptela FM-Eco4+", "AIS140", "GT06", "TLT-FMB920"];

type VehicleForm = {
  regNumber: string; make: string; model: string; year: string;
  type: string; capacity: string; fuelType: string; branch: string;
  gpsDevice: string; driver: string; insuranceExpiry: string;
  fitnessExpiry: string; permitExpiry: string;
};

const EMPTY_FORM: VehicleForm = {
  regNumber: "", make: "", model: "", year: new Date().getFullYear().toString(),
  type: "", capacity: "", fuelType: "", branch: "", gpsDevice: "", driver: "",
  insuranceExpiry: "", fitnessExpiry: "", permitExpiry: "",
};

export default function FleetPage() {
  const [vehicles, setVehicles] = useState(mockVehicles);
  const [search, setSearch]           = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedVehicle, setSelectedVehicle] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState<VehicleForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<VehicleForm>>({});

  const filtered = vehicles.filter(v => {
    const matchSearch =
      v.regNumber.toLowerCase().includes(search.toLowerCase()) ||
      v.make.toLowerCase().includes(search.toLowerCase()) ||
      (v.driver ?? "").toLowerCase().includes(search.toLowerCase());
    const matchStatus = statusFilter === "all" || v.status === statusFilter;
    return matchSearch && matchStatus;
  });

  const selectedVehicleData = vehicles.find(v => v.id === selectedVehicle);

  const isExpiringSoon = (dateStr: string) => {
    const days = Math.floor((new Date(dateStr).getTime() - Date.now()) / 86400000);
    return days <= 30;
  };

  const validate = (): boolean => {
    const e: Partial<VehicleForm> = {};
    if (!form.regNumber.trim()) e.regNumber = "Registration number is required";
    else if (!/^[A-Z]{2}\d{2}[A-Z]{1,3}\d{4}$/i.test(form.regNumber.replace(/\s/g, "")))
      e.regNumber = "Invalid format (e.g. MH12AB1234)";
    if (!form.make.trim())     e.make  = "Make is required";
    if (!form.model.trim())    e.model = "Model is required";
    if (!form.type)            e.type  = "Select vehicle type";
    if (!form.capacity.trim()) e.capacity = "Capacity is required";
    if (!form.fuelType)        e.fuelType = "Select fuel type";
    if (!form.branch)          e.branch   = "Select branch";
    if (!form.insuranceExpiry) e.insuranceExpiry = "Insurance expiry is required";
    if (!form.fitnessExpiry)   e.fitnessExpiry   = "Fitness expiry is required";
    if (!form.permitExpiry)    e.permitExpiry    = "Permit expiry is required";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    const newVehicle = {
      id: `VH${String(vehicles.length + 1).padStart(3, "0")}`,
      regNumber: form.regNumber.toUpperCase().replace(/\s/g, ""),
      type: form.type,
      make: form.make,
      model: form.model,
      year: parseInt(form.year) || new Date().getFullYear(),
      capacity: form.capacity,
      fuelType: form.fuelType,
      status: "Available" as const,
      driver: form.driver || null,
      driverId: null,
      gpsDevice: form.gpsDevice || "Pending",
      lastLocation: { lat: 19.076, lng: 72.877, address: `${form.branch} Depot` },
      speed: 0, fuel: 100, odometer: 0, utilization: 0, engineStatus: "OFF",
      insuranceExpiry: form.insuranceExpiry,
      fitnessExpiry:   form.fitnessExpiry,
      permitExpiry:    form.permitExpiry,
      branch: form.branch,
      nextService: 10000, currentTrip: null,
    };
    setVehicles(prev => [newVehicle as any, ...prev]);
    toast.success(`Vehicle ${newVehicle.regNumber} added successfully!`, {
      description: `${form.make} ${form.model} registered at ${form.branch}`,
    });
    setShowAddModal(false);
    setForm(EMPTY_FORM);
    setErrors({});
  };

  const field = (key: keyof VehicleForm) => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setForm(p => ({ ...p, [key]: e.target.value }));
      if (errors[key]) setErrors(p => ({ ...p, [key]: undefined }));
    },
  });

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Fleet Management" subtitle={`${vehicles.length} vehicles registered`} />

      {/* Stats Bar */}
      <div className="px-6 py-3 app-topbar grid grid-cols-4 gap-4 shrink-0">
        {[
          { label: "Total",       value: "127", color: "text-slate-300" },
          { label: "On Trip",     value: "54",  color: "text-blue-400" },
          { label: "Available",   value: "35",  color: "text-emerald-400" },
          { label: "Maintenance", value: "8",   color: "text-red-400" },
        ].map(stat => (
          <div key={stat.label} className="text-center">
            <p className={`text-xl font-bold ${stat.color}`}>{stat.value}</p>
            <p className="text-xs text-slate-500">{stat.label}</p>
          </div>
        ))}
      </div>

      <div className="flex-1 overflow-hidden flex">
        {/* Main Fleet List */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* Controls */}
          <div className="flex items-center gap-3 mb-5">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search vehicles, drivers..."
                className="pl-9 text-sm"
              />
            </div>
            <div className="flex gap-1">
              {["all", "On Trip", "Available", "Idle", "Maintenance"].map(s => (
                <button
                  key={s}
                  onClick={() => setStatusFilter(s)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                    statusFilter === s ? "bg-blue-600 text-white" : "app-surface-2 app-text-muted"
                  }`}
                >
                  {s === "all" ? "All" : s}
                </button>
              ))}
            </div>
            <Button
              size="sm"
              onClick={() => setShowAddModal(true)}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs ml-auto"
            >
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Add Vehicle
            </Button>
          </div>

          {/* Vehicle Grid */}
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 app-text-faint">
              <Truck className="w-12 h-12 mb-3 opacity-30" />
              <p className="text-sm">No vehicles found</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((vehicle, i) => {
                const config = statusConfig[vehicle.status] || statusConfig["Available"];
                const isSelected = vehicle.id === selectedVehicle;
                const insuranceExpiring = isExpiringSoon(vehicle.insuranceExpiry);
                const fitnessExpiring   = isExpiringSoon(vehicle.fitnessExpiry);

                return (
                  <motion.div
                    key={vehicle.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.04 }}
                    onClick={() => setSelectedVehicle(isSelected ? null : vehicle.id)}
                    className={cn(
                      "border rounded-xl p-4 cursor-pointer transition-all hover:brightness-110",
                      config.bg, isSelected && "ring-2 ring-blue-500/50"
                    )}
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-10 h-10 rounded-xl bg-slate-800/80 flex items-center justify-center">
                          <Truck className={cn("w-5 h-5", config.color)} />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-white">{vehicle.regNumber}</p>
                          <p className="text-xs text-slate-400">{vehicle.make} {vehicle.model}</p>
                        </div>
                      </div>
                      <div className={cn("flex items-center gap-1.5 text-xs font-medium", config.color)}>
                        <div className={cn("w-1.5 h-1.5 rounded-full", config.dot, vehicle.speed > 0 && "animate-pulse")} />
                        {vehicle.status}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 mb-3">
                      {[
                        { icon: Gauge,     val: `${vehicle.speed}`,        sub: "km/h", cls: "text-slate-400" },
                        { icon: Fuel,      val: `${vehicle.fuel}%`,        sub: "Fuel", cls: "text-amber-400" },
                        { icon: TrendingUp,val: `${vehicle.utilization}%`, sub: "Util", cls: "text-blue-400" },
                      ].map(({ icon: Icon, val, sub, cls }) => (
                        <div key={sub} className="bg-slate-900/40 rounded-lg p-2 text-center">
                          <Icon className={cn("w-3.5 h-3.5 mx-auto mb-0.5", cls)} />
                          <p className="text-xs font-semibold text-white">{val}</p>
                          <p className="text-xs text-slate-600">{sub}</p>
                        </div>
                      ))}
                    </div>

                    <div className="mb-3">
                      <div className="flex justify-between text-xs text-slate-500 mb-1">
                        <span>Fuel Level</span><span>{vehicle.fuel}%</span>
                      </div>
                      <div className="h-1.5 bg-slate-700 rounded-full overflow-hidden">
                        <div
                          className={cn("h-1.5 rounded-full", vehicle.fuel > 50 ? "bg-emerald-500" : vehicle.fuel > 25 ? "bg-amber-500" : "bg-red-500")}
                          style={{ width: `${vehicle.fuel}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-3">
                      <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                      <span className="truncate">{vehicle.lastLocation.address}</span>
                    </div>

                    {vehicle.driver && (
                      <div className="flex items-center justify-between text-xs mb-3">
                        <span className="text-slate-500">Driver</span>
                        <span className="text-slate-300 font-medium">{vehicle.driver}</span>
                      </div>
                    )}

                    <div className="flex gap-1.5 flex-wrap">
                      {insuranceExpiring && (
                        <span className="flex items-center gap-1 bg-red-500/20 text-red-400 rounded-full px-2 py-0.5 text-xs">
                          <AlertTriangle className="w-3 h-3" /> Insurance
                        </span>
                      )}
                      {fitnessExpiring && (
                        <span className="flex items-center gap-1 bg-amber-500/20 text-amber-400 rounded-full px-2 py-0.5 text-xs">
                          <AlertTriangle className="w-3 h-3" /> Fitness
                        </span>
                      )}
                      {!insuranceExpiring && !fitnessExpiring && (
                        <span className="flex items-center gap-1 bg-emerald-500/10 text-emerald-500 rounded-full px-2 py-0.5 text-xs">
                          <CheckCircle2 className="w-3 h-3" /> Docs OK
                        </span>
                      )}
                      <span className="flex items-center gap-1 bg-slate-700/50 text-slate-400 rounded-full px-2 py-0.5 text-xs">
                        {vehicle.odometer.toLocaleString("en-US")} km
                      </span>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </div>

        {/* Vehicle Detail Panel */}
        <AnimatePresence>
          {selectedVehicle && selectedVehicleData && (
            <motion.div
              key="detail"
              initial={{ opacity: 0, x: 30 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 30 }}
              className="w-80 overflow-y-auto p-5 space-y-4 shrink-0 app-surface border-l"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-white">{selectedVehicleData.regNumber}</h3>
                <button onClick={() => setSelectedVehicle(null)} className="text-slate-500 hover:text-slate-300">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="app-surface-2 rounded-xl p-3 space-y-2 text-xs">
                <p className="app-text-muted font-medium">Vehicle Details</p>
                {([
                  ["Make/Model", `${selectedVehicleData.make} ${selectedVehicleData.model}`],
                  ["Year",       selectedVehicleData.year],
                  ["Type",       selectedVehicleData.type],
                  ["Capacity",   selectedVehicleData.capacity],
                  ["Fuel Type",  selectedVehicleData.fuelType],
                  ["GPS Device", selectedVehicleData.gpsDevice],
                  ["Odometer",   `${selectedVehicleData.odometer.toLocaleString("en-US")} km`],
                  ["Branch",     selectedVehicleData.branch],
                ] as [string, string | number][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between">
                    <span className="text-slate-500">{k}</span>
                    <span className="text-slate-200 font-medium">{String(v)}</span>
                  </div>
                ))}
              </div>

              <div className="app-surface-2 rounded-xl p-3 space-y-2 text-xs">
                <p className="app-text-muted font-medium">Document Validity</p>
                {([
                  ["Insurance", selectedVehicleData.insuranceExpiry],
                  ["Fitness",   selectedVehicleData.fitnessExpiry],
                  ["Permit",    selectedVehicleData.permitExpiry],
                ] as [string, string][]).map(([doc, date]) => (
                  <div key={doc} className="flex justify-between">
                    <span className="text-slate-500">{doc}</span>
                    <span className={isExpiringSoon(date) ? "text-red-400 font-medium" : "text-emerald-400"}>
                      {new Date(date).toLocaleDateString("en-IN")}
                    </span>
                  </div>
                ))}
                <div className="flex justify-between">
                  <span className="text-slate-500">Next Service</span>
                  <span className="text-blue-400">{selectedVehicleData.nextService.toLocaleString("en-US")} km</span>
                </div>
              </div>

              <div className="space-y-2">
                <Button className="w-full bg-blue-600 hover:bg-blue-700 text-white text-xs h-8">
                  <Navigation className="w-3.5 h-3.5 mr-1.5" /> Track Live
                </Button>
                <Button variant="outline" className="w-full border-slate-700 text-slate-300 text-xs h-8 bg-transparent">
                  <FileText className="w-3.5 h-3.5 mr-1.5" /> Trip History
                </Button>
                <Button variant="outline" className="w-full border-slate-700 text-slate-300 text-xs h-8 bg-transparent">
                  <Settings className="w-3.5 h-3.5 mr-1.5" /> Schedule Service
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Add Vehicle Modal ── */}
      <Dialog open={showAddModal} onOpenChange={open => { setShowAddModal(open); if (!open) { setForm(EMPTY_FORM); setErrors({}); } }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto app-surface">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg app-text">
              <div className="w-8 h-8 rounded-lg bg-blue-600/20 flex items-center justify-center">
                <Truck className="w-4 h-4 text-blue-400" />
              </div>
              Add New Vehicle
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-5 py-2">
            {/* Section 1 — Basic Info */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">Basic Information</p>
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <Label className="text-xs app-text-muted mb-1.5 block">Registration Number <span className="text-red-400">*</span></Label>
                  <Input
                    {...field("regNumber")}
                    placeholder="e.g. MH12AB1234"
                    className={cn("uppercase", errors.regNumber && "border-red-500")}
                  />
                  {errors.regNumber && <p className="text-xs text-red-400 mt-1">{errors.regNumber}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Make / Brand <span className="text-red-400">*</span></Label>
                  <Input {...field("make")} placeholder="e.g. Tata, Ashok Leyland" className={cn(errors.make && "border-red-500")} />
                  {errors.make && <p className="text-xs text-red-400 mt-1">{errors.make}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Model <span className="text-red-400">*</span></Label>
                  <Input {...field("model")} placeholder="e.g. Prima 4928.S" className={cn(errors.model && "border-red-500")} />
                  {errors.model && <p className="text-xs text-red-400 mt-1">{errors.model}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Manufacturing Year</Label>
                  <Input {...field("year")} type="number" min="2000" max={new Date().getFullYear()} placeholder={String(new Date().getFullYear())} />
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Load Capacity</Label>
                  <Input {...field("capacity")} placeholder="e.g. 28 Ton, 15 KL" className={cn(errors.capacity && "border-red-500")} />
                  {errors.capacity && <p className="text-xs text-red-400 mt-1">{errors.capacity}</p>}
                </div>
              </div>
            </div>

            {/* Section 2 — Type & Spec */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">Specifications</p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Vehicle Type <span className="text-red-400">*</span></Label>
                  <Select value={form.type} onValueChange={v => { setForm(p => ({ ...p, type: v ?? "" })); setErrors(p => ({ ...p, type: undefined })); }}>
                    <SelectTrigger className={cn(errors.type && "border-red-500")}>
                      <SelectValue placeholder="Select type" />
                    </SelectTrigger>
                    <SelectContent>
                      {VEHICLE_TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.type && <p className="text-xs text-red-400 mt-1">{errors.type}</p>}
                </div>

                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block">Fuel Type <span className="text-red-400">*</span></Label>
                  <Select value={form.fuelType} onValueChange={v => { setForm(p => ({ ...p, fuelType: v ?? "" })); setErrors(p => ({ ...p, fuelType: undefined })); }}>
                    <SelectTrigger className={cn(errors.fuelType && "border-red-500")}>
                      <SelectValue placeholder="Select fuel" />
                    </SelectTrigger>
                    <SelectContent>
                      {FUEL_TYPES.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {errors.fuelType && <p className="text-xs text-red-400 mt-1">{errors.fuelType}</p>}
                </div>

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
                  <Label className="text-xs app-text-muted mb-1.5 block">GPS Device</Label>
                  <Select value={form.gpsDevice} onValueChange={v => setForm(p => ({ ...p, gpsDevice: v ?? "" }))}>
                    <SelectTrigger><SelectValue placeholder="Select GPS device" /></SelectTrigger>
                    <SelectContent>
                      {GPS_DEVICES.map(g => <SelectItem key={g} value={g}>{g}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>

                <div className="col-span-2">
                  <Label className="text-xs app-text-muted mb-1.5 block">Assigned Driver (optional)</Label>
                  <Input {...field("driver")} placeholder="Driver full name" />
                </div>
              </div>
            </div>

            {/* Section 3 — Documents */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider app-text-faint mb-3">Document Expiry Dates</p>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Insurance <span className="text-red-400">*</span>
                  </Label>
                  <Input type="date" {...field("insuranceExpiry")} className={cn(errors.insuranceExpiry && "border-red-500")} />
                  {errors.insuranceExpiry && <p className="text-xs text-red-400 mt-1">{errors.insuranceExpiry}</p>}
                </div>
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Fitness <span className="text-red-400">*</span>
                  </Label>
                  <Input type="date" {...field("fitnessExpiry")} className={cn(errors.fitnessExpiry && "border-red-500")} />
                  {errors.fitnessExpiry && <p className="text-xs text-red-400 mt-1">{errors.fitnessExpiry}</p>}
                </div>
                <div>
                  <Label className="text-xs app-text-muted mb-1.5 block flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Permit <span className="text-red-400">*</span>
                  </Label>
                  <Input type="date" {...field("permitExpiry")} className={cn(errors.permitExpiry && "border-red-500")} />
                  {errors.permitExpiry && <p className="text-xs text-red-400 mt-1">{errors.permitExpiry}</p>}
                </div>
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setShowAddModal(false); setForm(EMPTY_FORM); setErrors({}); }}>
              Cancel
            </Button>
            <Button onClick={handleSubmit} className="bg-blue-600 hover:bg-blue-700 text-white">
              <Plus className="w-4 h-4 mr-1.5" /> Register Vehicle
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
