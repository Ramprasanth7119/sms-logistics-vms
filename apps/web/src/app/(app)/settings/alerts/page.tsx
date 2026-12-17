"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/common/page";
import { useCan } from "@/lib/auth/session";
import { PillTabs, TabPanel } from "@/components/common/tabs";
import { Rules } from "@/components/alerts/settings/rules";
import { Destinations } from "@/components/alerts/settings/destinations";
import { Channels } from "@/components/alerts/settings/channels";
import { DeliveryLog } from "@/components/alerts/settings/delivery-log";

type Tab = "rules" | "destinations" | "channels" | "log";

function AlertSettingsScreen() {
  const can = useCan();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as Tab | null) ?? "rules";
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "rules", label: "Rules", show: can("alert.read") },
    { key: "destinations", label: "Destinations", show: can("alert.read") },
    { key: "channels", label: "Channels & quiet hours", show: can("notification.manage") },
    { key: "log", label: "Delivery log", show: can("notification.manage") },
  ];
  return (
    <>
      <PageHeader title="Alerts & notifications" description="What raises an alert, who hears about it, and how: in-app, email, Telegram and WhatsApp." />
      <PillTabs label="Alert settings" panelId="alert-settings-panel" scroll tabs={tabs.filter((t) => t.show)} value={tab} onChange={(key) => router.replace(`/settings/alerts?tab=${key}`)} />
      <TabPanel id="alert-settings-panel" value={tab}>
        {tab === "rules" && <Rules />}
        {tab === "destinations" && <Destinations />}
        {tab === "channels" && can("notification.manage") && <Channels />}
        {tab === "log" && can("notification.manage") && <DeliveryLog />}
      </TabPanel>
    </>
  );
}

export default function AlertSettingsPage() {
  return (
    <Suspense>
      <AlertSettingsScreen />
    </Suspense>
  );
}
