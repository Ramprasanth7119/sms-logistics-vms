"use client";

import { MilkFleet } from "@/components/milk/fleet";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkFleetPage() {
  return (
    <MilkPage title="Milk fleet" description="A/C containers and milk tankers: status, documents and service.">
      {(view) => <MilkFleet view={view} />}
    </MilkPage>
  );
}
