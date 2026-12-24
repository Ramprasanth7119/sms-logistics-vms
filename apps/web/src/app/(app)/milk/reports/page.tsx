"use client";

import { MilkReports } from "@/components/milk/reports";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkReportsPage() {
  return (
    <MilkPage title="Milk reports" description="Pick the days, vehicle type and client, then download as Excel.">
      {(view, money) => <MilkReports view={view} money={money} />}
    </MilkPage>
  );
}
