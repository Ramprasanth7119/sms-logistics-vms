"use client";

import { MilkRules } from "@/components/milk/rules";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkRulesPage() {
  return (
    <MilkPage title="Rules and targets" description="The thresholds, route times and mileage targets the pages use.">
      {(view, money) => <MilkRules view={view} money={money} />}
    </MilkPage>
  );
}
