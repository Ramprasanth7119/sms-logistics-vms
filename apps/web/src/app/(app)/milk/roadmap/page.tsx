"use client";

import { MilkPage } from "@/components/milk/milk-page";
import { MilkRoadmap } from "@/components/milk/roadmap";
import { PrintButton } from "@/components/milk/print-button";

export default function MilkRoadmapPage() {
  return (
    <MilkPage money title="Roadmap and add-ons" description="What is built, what comes next, and what needs a paid service and approval." actions={<PrintButton />}>
      {() => <MilkRoadmap />}
    </MilkPage>
  );
}
