"use client";

import { MilkOverview } from "@/components/milk/overview";
import { MilkPage } from "@/components/milk/milk-page";
import { ScenarioSwitch } from "@/components/milk/scenario-switch";

export default function MilkOverviewPage() {
  return (
    <MilkPage title="Command Center" description="Milk tankers and A/C containers at a glance: where they are, what needs attention, cold chain and fuel." actions={<ScenarioSwitch />}>
      {(view) => <MilkOverview view={view} />}
    </MilkPage>
  );
}
