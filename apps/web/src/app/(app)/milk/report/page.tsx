"use client";

import { MilkPage } from "@/components/milk/milk-page";
import { MilkReport } from "@/components/milk/report";

export default function MilkReportPage() {
  return (
    <MilkPage title="AI daily report" description="The previous day at 08:00: what is confirmed, what is only suspected, and what to do about it.">
      {(view) => <MilkReport view={view} />}
    </MilkPage>
  );
}
