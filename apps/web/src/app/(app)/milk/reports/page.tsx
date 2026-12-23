"use client";

import { MilkReports } from "@/components/milk/reports";
import { MilkPage } from "@/components/milk/milk-page";
import { PrintButton } from "@/components/milk/print-button";

export default function MilkReportsPage() {
  return (
    <MilkPage title="Milk reports" description="Pick the days, vehicle type and client, then download as Excel or print to PDF." actions={<PrintButton />}>
      {(view, money) => <MilkReports view={view} money={money} />}
    </MilkPage>
  );
}
