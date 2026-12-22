"use client";

import { MilkFuel } from "@/components/milk/fuel";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkFuelPage() {
  return (
    <MilkPage title="Milk fuel & mileage" description="Diesel, km per litre against target, cost per km and the checks on diesel entries.">
      {(view) => <MilkFuel view={view} />}
    </MilkPage>
  );
}
