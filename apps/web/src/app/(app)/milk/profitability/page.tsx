"use client";

import { MilkProfitability } from "@/components/milk/profitability";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkProfitabilityPage() {
  return (
    <MilkPage title="Profitability and cost" description="Cost and margin by vehicle, route and client." money>
      {(view) => <MilkProfitability view={view} />}
    </MilkPage>
  );
}
