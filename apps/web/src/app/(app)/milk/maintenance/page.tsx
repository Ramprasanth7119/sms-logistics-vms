"use client";

import { MilkMaintenance } from "@/components/milk/maintenance";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkMaintenancePage() {
  return (
    <MilkPage title="Maintenance" description="Documents, service intervals, work done and repeat breakdowns.">
      {(view) => <MilkMaintenance view={view} />}
    </MilkPage>
  );
}
