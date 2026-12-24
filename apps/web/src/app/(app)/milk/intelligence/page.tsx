"use client";

import { MilkIntelligence } from "@/components/milk/intelligence";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkIntelligencePage() {
  return (
    <MilkPage title="AI intelligence" description="The questions management asks, answered by rules from the records.">
      {(view, money) => <MilkIntelligence view={view} money={money} />}
    </MilkPage>
  );
}
