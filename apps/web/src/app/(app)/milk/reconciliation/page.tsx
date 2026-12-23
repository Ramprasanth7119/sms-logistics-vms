"use client";

import { MilkReconciliation } from "@/components/milk/reconciliation";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkReconciliationPage() {
  return (
    <MilkPage title="Billing reconciliation" description="Shreeja statement km against GPS trips and odometer." money>
      {(view) => <MilkReconciliation view={view} />}
    </MilkPage>
  );
}
