"use client";

import { MilkColdChain } from "@/components/milk/cold-chain";
import { MilkPage } from "@/components/milk/milk-page";

export default function MilkColdChainPage() {
  return (
    <MilkPage title="Cold chain" description="Live reefer temperatures of the A/C containers, the 5 °C limit and the incidents.">
      {(view) => <MilkColdChain view={view} />}
    </MilkPage>
  );
}
