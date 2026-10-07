"use client";

import { TopBar } from "@/legacy/components/layout/topbar";
import { useState } from "react";
import { Settings, Bell, Shield, Globe, Database, Zap, MapPin, Smartphone } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const settingsSections = [
  {
    id: "notifications",
    icon: Bell,
    title: "Notifications",
    description: "Configure alert channels",
    settings: [
      { key: "sms_alerts", label: "SMS Alerts", description: "Send SMS on critical events", enabled: true },
      { key: "whatsapp", label: "WhatsApp Notifications", description: "WhatsApp business messages", enabled: true },
      { key: "email_alerts", label: "Email Alerts", description: "Email reports and alerts", enabled: true },
      { key: "push_notif", label: "Push Notifications", description: "Mobile app push alerts", enabled: true },
      { key: "in_app", label: "In-App Notifications", description: "Dashboard notification center", enabled: true },
    ],
  },
  {
    id: "tracking",
    icon: MapPin,
    title: "GPS Tracking",
    description: "Vehicle tracking settings",
    settings: [
      { key: "live_tracking", label: "Live Tracking", description: "Real-time GPS position updates", enabled: true },
      { key: "geofence", label: "Geo-fence Alerts", description: "Alerts on geo-fence violations", enabled: true },
      { key: "speed_alert", label: "Speed Alerts", description: "Notify on speed violations", enabled: true },
      { key: "idle_alert", label: "Idle Alerts", description: "Alert after 30 min idle", enabled: true },
      { key: "route_deviation", label: "Route Deviation", description: "Alert on route deviation", enabled: false },
    ],
  },
  {
    id: "security",
    icon: Shield,
    title: "Security",
    description: "Access & authentication",
    settings: [
      { key: "mfa", label: "Multi-Factor Auth", description: "Require MFA for all users", enabled: true },
      { key: "session_timeout", label: "Session Timeout", description: "Auto logout after 8 hours", enabled: true },
      { key: "audit_log", label: "Audit Logging", description: "Log all user actions", enabled: true },
      { key: "ip_whitelist", label: "IP Whitelist", description: "Restrict access by IP", enabled: false },
    ],
  },
];

export default function SettingsPage() {
  const [settings, setSettings] = useState<Record<string, boolean>>({
    sms_alerts: true, whatsapp: true, email_alerts: true, push_notif: true, in_app: true,
    live_tracking: true, geofence: true, speed_alert: true, idle_alert: true, route_deviation: false,
    mfa: true, session_timeout: true, audit_log: true, ip_whitelist: false,
  });

  const toggle = (key: string) => {
    setSettings(s => ({ ...s, [key]: !s[key] }));
  };

  return (
    <div className="flex flex-col h-full">
      <TopBar title="Settings & Configuration" subtitle="System preferences & integrations" />

      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {/* Integrations */}
        <div className="app-card p-5">
          <h3 className="text-sm font-semibold app-text mb-4">Active Integrations</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { name: "Google Maps", status: "Connected", icon: "🗺️", color: "emerald" },
              { name: "Razorpay", status: "Connected", icon: "💳", color: "emerald" },
              { name: "GST Portal", status: "Connected", icon: "🏛️", color: "emerald" },
              { name: "Twilio SMS", status: "Connected", icon: "📱", color: "emerald" },
              { name: "Firebase", status: "Connected", icon: "🔥", color: "emerald" },
              { name: "FASTag API", status: "Connected", icon: "🛣️", color: "emerald" },
              { name: "MapMyIndia", status: "Inactive", icon: "📍", color: "slate" },
              { name: "WhatsApp Biz", status: "Connected", icon: "💬", color: "emerald" },
            ].map(intg => (
              <div key={intg.name} className="app-surface-2 rounded-xl p-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-lg">{intg.icon}</span>
                  <div>
                    <p className="text-xs font-medium app-text">{intg.name}</p>
                    <p className={cn("text-xs", intg.color === "emerald" ? "text-emerald-400" : "text-slate-500")}>
                      {intg.status}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Setting Sections */}
        {settingsSections.map(section => (
          <div key={section.id} className="app-card overflow-hidden">
            <div className="flex items-center gap-3 p-4 border-b app-border">
              <div className="w-8 h-8 rounded-lg bg-blue-500/20 flex items-center justify-center">
                <section.icon className="w-4 h-4 text-blue-500" />
              </div>
              <div>
                <p className="text-sm font-semibold app-text">{section.title}</p>
                <p className="text-xs app-text-faint">{section.description}</p>
              </div>
            </div>
            <div>
              {section.settings.map(setting => (
                <div key={setting.key} className="flex items-center justify-between px-4 py-3 border-b app-border app-table-row">
                  <div>
                    <p className="text-sm app-text">{setting.label}</p>
                    <p className="text-xs app-text-faint">{setting.description}</p>
                  </div>
                  <Switch
                    checked={settings[setting.key] ?? setting.enabled}
                    onCheckedChange={() => toggle(setting.key)}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}

        {/* ETA Notification Settings */}
        <div className="app-card p-5">
          <h3 className="text-sm font-semibold app-text mb-4">ETA & Arrival Notifications</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label className="text-xs app-text-muted mb-1.5 block">Notify Before Arrival (minutes)</Label>
              <Input defaultValue="30" type="number" className="text-sm" />
              <p className="text-xs app-text-faint mt-1">Sends SMS + WhatsApp to consignee</p>
            </div>
            <div>
              <Label className="text-xs app-text-muted mb-1.5 block">Notify Before Arrival (km)</Label>
              <Input defaultValue="15" type="number" className="text-sm" />
              <p className="text-xs app-text-faint mt-1">Triggers when vehicle is X km away</p>
            </div>
          </div>
          <Button className="mt-4 bg-blue-600 hover:bg-blue-700 text-white text-sm">
            Save ETA Settings
          </Button>
        </div>
      </div>
    </div>
  );
}

