"use client";

import { MilkDrivers } from "@/components/milk/drivers";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkDriversPage() {
  return (
    <MilkPage title="Milk drivers" description="Scorecard, attendance and what a driver sees.">
      {(view) => <MilkDrivers view={view} />}
    </MilkPage>
  );
}
