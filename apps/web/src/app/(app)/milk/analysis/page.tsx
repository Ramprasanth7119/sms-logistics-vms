"use client";

import { MilkAnalysis } from "@/components/milk/analysis";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkAnalysisPage() {
  return (
    <MilkPage money title="Milk analysis" description="Profit, margins and how the Milk work is running. For viewing: the Milk desk runs the Milk work.">
      {(view) => <MilkAnalysis view={view} />}
    </MilkPage>
  );
}
