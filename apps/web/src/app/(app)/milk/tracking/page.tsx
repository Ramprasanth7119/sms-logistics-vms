"use client";

import { MilkPage } from "@/components/milk/milk-page";
import { MilkTracking } from "@/components/milk/tracking";

export default function MilkTrackingPage() {
  return (
    <MilkPage title="Milk live tracking" description="Where the milk vehicles are, their route and progress, speed and reefer temperature.">
      {(view) => <MilkTracking view={view} />}
    </MilkPage>
  );
}
