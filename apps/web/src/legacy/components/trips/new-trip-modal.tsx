"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, MapPin, Search, Truck, Users, Package, Navigation, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mockVehicles, mockDrivers } from "@/legacy/mock-data";

const popularLocations = [
  "Mumbai Warehouse, MIDC Andheri East",
  "Pune Distribution Center, Chakan",
  "Bangalore ICD, Whitefield",
  "Delhi NCR Depot, Manesar",
  "Chennai Port, Rajaji Salai",
  "Ahmedabad GIDC, Vatva",
  "Hyderabad BHEL, Patancheru",
  "Kolkata ICD, Dankuni",
];

export function NewTripModal({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(1);
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [showOriginSuggestions, setShowOriginSuggestions] = useState(false);
  const [showDestSuggestions, setShowDestSuggestions] = useState(false);
  const [selectedVehicle, setSelectedVehicle] = useState("");
  const [selectedDriver, setSelectedDriver] = useState("");
  const [cargo, setCargo] = useState("");
  const [weight, setWeight] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const originSuggestions = popularLocations.filter(l =>
    l.toLowerCase().includes(origin.toLowerCase()) && origin.length > 1
  );
  const destSuggestions = popularLocations.filter(l =>
    l.toLowerCase().includes(destination.toLowerCase()) && destination.length > 1
  );

  const availableVehicles = mockVehicles.filter(v => v.status === "Available" || v.status === "Idle");
  const availableDrivers = mockDrivers.filter(d => d.status === "Available");

  const handleSubmit = () => {
    setSubmitted(true);
    setTimeout(onClose, 2500);
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-slate-900 border border-slate-700/50 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-slate-700/50">
          <div>
            <h2 className="text-lg font-semibold text-white">Create New Trip</h2>
            <p className="text-xs text-slate-400 mt-0.5">Step {step} of 3</p>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Indicators */}
        <div className="flex items-center gap-0 px-5 py-3 border-b border-slate-700/50">
          {[
            { n: 1, label: "Route" },
            { n: 2, label: "Vehicle & Driver" },
            { n: 3, label: "Cargo & Confirm" },
          ].map((s, i) => (
            <div key={s.n} className="flex items-center flex-1">
              <div className="flex items-center gap-2">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                  step > s.n ? "bg-emerald-500 text-white" :
                  step === s.n ? "bg-blue-600 text-white" :
                  "bg-slate-800 text-slate-500"
                }`}>
                  {step > s.n ? <CheckCircle2 className="w-4 h-4" /> : s.n}
                </div>
                <span className={`text-xs ${step === s.n ? "text-white" : "text-slate-500"}`}>{s.label}</span>
              </div>
              {i < 2 && <div className="flex-1 h-px bg-slate-700 mx-3" />}
            </div>
          ))}
        </div>

        <div className="p-5 overflow-y-auto max-h-[calc(90vh-200px)]">
          {submitted ? (
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              className="text-center py-10"
            >
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: "spring", delay: 0.1 }}
                className="w-16 h-16 rounded-full bg-emerald-500/20 flex items-center justify-center mx-auto mb-4"
              >
                <CheckCircle2 className="w-8 h-8 text-emerald-400" />
              </motion.div>
              <h3 className="text-lg font-semibold text-white mb-1">Trip Created Successfully!</h3>
              <p className="text-sm text-slate-400">LR number assigned · Tracking activated · Driver notified</p>
            </motion.div>
          ) : (
            <>
              {/* Step 1: Route */}
              {step === 1 && (
                <div className="space-y-5">
                  <div className="relative">
                    <Label className="text-xs text-slate-400 mb-2 block">Pickup Location</Label>
                    <div className="relative">
                      <MapPin className="absolute left-3 top-3 w-4 h-4 text-green-400" />
                      <Input
                        value={origin}
                        onChange={(e) => { setOrigin(e.target.value); setShowOriginSuggestions(true); }}
                        onFocus={() => setShowOriginSuggestions(true)}
                        placeholder="Enter pickup address or company name..."
                        className="pl-9 bg-slate-800 border-slate-600 text-slate-200 placeholder:text-slate-500"
                      />
                    </div>
                    {showOriginSuggestions && originSuggestions.length > 0 && (
                      <div className="absolute z-10 w-full mt-1 bg-slate-800 border border-slate-600 rounded-lg overflow-hidden shadow-xl">
                        {originSuggestions.map((s, i) => (
                          <button
                            key={i}
                            onClick={() => { setOrigin(s); setShowOriginSuggestions(false); }}
                            className="w-full text-left px-3 py-2.5 text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                          >
                            <MapPin className="w-3.5 h-3.5 text-green-400 shrink-0" />
                            {s}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="flex-1 h-px bg-slate-700" />
                    <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center">
                      <Navigation className="w-4 h-4 text-blue-400" />
                    </div>
                    <div className="flex-1 h-px bg-slate-700" />
                  </div>

                  <div className="relative">
                    <Label className="text-xs text-slate-400 mb-2 block">Drop Location</Label>
                    <div className="relative">
                      <MapPin className="absolute left-3 top-3 w-4 h-4 text-red-400" />
                      <Input
                        value={destination}
                        onChange={(e) => { setDestination(e.target.value); setShowDestSuggestions(true); }}
                        onFocus={() => setShowDestSuggestions(true)}
                        placeholder="Enter delivery address or company name..."
                        className="pl-9 bg-slate-800 border-slate-600 text-slate-200 placeholder:text-slate-500"
                      />
                    </div>
                    {showDestSuggestions && destSuggestions.length > 0 && (
                      <div className="absolute z-10 w-full mt-1 bg-slate-800 border border-slate-600 rounded-lg overflow-hidden shadow-xl">
                        {destSuggestions.map((s, i) => (
                          <button
                            key={i}
                            onClick={() => { setDestination(s); setShowDestSuggestions(false); }}
                            className="w-full text-left px-3 py-2.5 text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                          >
                            <MapPin className="w-3.5 h-3.5 text-red-400 shrink-0" />
                            {s}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {origin && destination && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="bg-blue-500/10 border border-blue-500/30 rounded-xl p-3"
                    >
                      <p className="text-xs text-blue-400 font-medium mb-2">Route Preview (Google Maps)</p>
                      <div className="bg-slate-800 rounded-lg h-32 flex items-center justify-center text-slate-500 text-sm">
                        <div className="text-center">
                          <div className="flex items-center gap-2 justify-center mb-1">
                            <span className="text-green-400 font-medium">{origin.split(",")[0]}</span>
                            <span>→</span>
                            <span className="text-red-400 font-medium">{destination.split(",")[0]}</span>
                          </div>
                          <p className="text-xs">Estimated distance: ~250 km · ~5.5 hrs</p>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </div>
              )}

              {/* Step 2: Vehicle & Driver */}
              {step === 2 && (
                <div className="space-y-4">
                  <div>
                    <Label className="text-xs text-slate-400 mb-2 block">Select Vehicle</Label>
                    <div className="grid gap-2">
                      {availableVehicles.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => setSelectedVehicle(v.id)}
                          className={`w-full text-left p-3 rounded-xl border transition-all ${
                            selectedVehicle === v.id
                              ? "border-blue-500 bg-blue-500/10"
                              : "border-slate-700 bg-slate-800/50 hover:border-slate-600"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Truck className="w-4 h-4 text-blue-400" />
                              <div>
                                <p className="text-sm font-medium text-slate-200">{v.regNumber}</p>
                                <p className="text-xs text-slate-500">{v.make} {v.model} · {v.capacity}</p>
                              </div>
                            </div>
                            <div className="text-right text-xs">
                              <p className="text-emerald-400">{v.status}</p>
                              <p className="text-slate-600">{v.branch}</p>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <Label className="text-xs text-slate-400 mb-2 block">Select Driver</Label>
                    <div className="grid gap-2">
                      {availableDrivers.map((d) => (
                        <button
                          key={d.id}
                          onClick={() => setSelectedDriver(d.id)}
                          className={`w-full text-left p-3 rounded-xl border transition-all ${
                            selectedDriver === d.id
                              ? "border-violet-500 bg-violet-500/10"
                              : "border-slate-700 bg-slate-800/50 hover:border-slate-600"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <div className="w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center text-xs font-bold text-slate-300">
                                {d.name.split(" ").map((n: string) => n[0]).join("")}
                              </div>
                              <div>
                                <p className="text-sm font-medium text-slate-200">{d.name}</p>
                                <p className="text-xs text-slate-500">★ {d.rating} · {d.totalTrips} trips · {d.onTimeDelivery}% OTD</p>
                              </div>
                            </div>
                            <div className="text-right text-xs">
                              <p className="text-emerald-400">Available</p>
                              <p className="text-slate-600">{d.branch}</p>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Step 3: Cargo */}
              {step === 3 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label className="text-xs text-slate-400 mb-2 block">Cargo Type</Label>
                      <Input
                        value={cargo}
                        onChange={(e) => setCargo(e.target.value)}
                        placeholder="e.g. Electronic Components"
                        className="bg-slate-800 border-slate-600 text-slate-200"
                      />
                    </div>
                    <div>
                      <Label className="text-xs text-slate-400 mb-2 block">Weight (kg)</Label>
                      <Input
                        value={weight}
                        onChange={(e) => setWeight(e.target.value)}
                        placeholder="e.g. 15000"
                        type="number"
                        className="bg-slate-800 border-slate-600 text-slate-200"
                      />
                    </div>
                  </div>

                  <div className="bg-slate-800/50 rounded-xl p-4 space-y-3">
                    <p className="text-sm font-medium text-slate-300">Trip Summary</p>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <p className="text-slate-500">From</p>
                        <p className="text-slate-200 font-medium">{origin || "—"}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">To</p>
                        <p className="text-slate-200 font-medium">{destination || "—"}</p>
                      </div>
                      <div>
                        <p className="text-slate-500">Vehicle</p>
                        <p className="text-slate-200 font-medium">
                          {availableVehicles.find(v => v.id === selectedVehicle)?.regNumber || "—"}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">Driver</p>
                        <p className="text-slate-200 font-medium">
                          {availableDrivers.find(d => d.id === selectedDriver)?.name || "—"}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-3 text-xs text-blue-400">
                    <p className="font-medium mb-1">Auto-enabled features:</p>
                    <ul className="space-y-0.5 text-blue-400/80">
                      <li>✓ GPS tracking activated on vehicle start</li>
                      <li>✓ ETA notifications at 30 min & 15 km before arrival</li>
                      <li>✓ Driver mobile app trip assigned</li>
                      <li>✓ Consignee SMS/WhatsApp notification</li>
                      <li>✓ E-Way bill linked automatically</li>
                    </ul>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!submitted && (
          <div className="p-4 border-t border-slate-700/50 flex justify-between">
            <Button
              variant="outline"
              onClick={step === 1 ? onClose : () => setStep(s => s - 1)}
              className="border-slate-700 text-slate-300 bg-transparent hover:bg-slate-800"
            >
              {step === 1 ? "Cancel" : "Back"}
            </Button>
            <Button
              onClick={step === 3 ? handleSubmit : () => setStep(s => s + 1)}
              disabled={
                (step === 1 && (!origin || !destination)) ||
                (step === 2 && (!selectedVehicle || !selectedDriver))
              }
              className="bg-blue-600 hover:bg-blue-700 text-white"
            >
              {step === 3 ? "Create Trip" : "Next"}
            </Button>
          </div>
        )}
      </motion.div>
    </div>
  );
}
