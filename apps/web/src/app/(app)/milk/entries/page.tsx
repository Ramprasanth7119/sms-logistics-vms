"use client";

import { MilkEntries } from "@/components/milk/entries";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkEntriesPage() {
  return (
    <MilkPage title="Add entries" description="Diesel bills, reefer readings and trip odometers typed by hand, checked before they are saved.">
      {(view) => <MilkEntries view={view} />}
    </MilkPage>
  );
}
