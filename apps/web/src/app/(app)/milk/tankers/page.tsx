"use client";

import { MilkPage } from "@/components/milk/milk-page";
import { MilkTankers } from "@/components/milk/tankers";

export default function MilkTankersPage() {
  return (
    <MilkPage title="Milk tankers" description="Shreeja tankers: loading points, milk collected, odometer against GPS and mileage with reasons.">
      {(view) => <MilkTankers view={view} />}
    </MilkPage>
  );
}
