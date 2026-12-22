"use client";

import { MilkOverview } from "@/components/milk/overview";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkOverviewPage() {
  return (
    <MilkPage title="Milk overview" description="Hatsun and Elanadu A/C containers and Shreeja milk tankers: moving, idle, delayed, temperature and maintenance.">
      {(view) => <MilkOverview view={view} />}
    </MilkPage>
  );
}
