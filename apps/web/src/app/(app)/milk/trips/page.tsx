"use client";

import { MilkTrips } from "@/components/milk/trips";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkTripsPage() {
  return (
    <MilkPage title="Milk trips and routes" description="Planned against actual for every demo trip, and how each route performs.">
      {(view) => <MilkTrips view={view} />}
    </MilkPage>
  );
}
