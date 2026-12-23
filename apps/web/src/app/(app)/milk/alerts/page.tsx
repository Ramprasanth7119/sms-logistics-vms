"use client";

import { MilkAlerts } from "@/components/milk/alerts";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkAlertsPage() {
  return (
    <MilkPage title="Alerts" description="Temperature, delay, stoppage, diesel and document alerts of the milk fleet.">
      {(view) => <MilkAlerts view={view} />}
    </MilkPage>
  );
}
