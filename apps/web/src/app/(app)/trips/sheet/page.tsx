"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/common/page";
import { TripSheet } from "@/components/trips/trip-sheet";
import { buttonVariants } from "@/components/ui/button";

export default function TripSheetPage() {
  return (
    <>
      <PageHeader
        title="Trips sheet"
        description="Type straight into the rows, like your sheet. The top row adds a trip."
        actions={
          <Link href="/trips" className={buttonVariants({ variant: "outline", size: "lg" })}>
            <ArrowLeft aria-hidden /> Trips list
          </Link>
        }
      />
      <TripSheet />
    </>
  );
}
