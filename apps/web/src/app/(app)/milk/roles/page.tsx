"use client";

import { MilkPage } from "@/components/milk/milk-page";
import { MilkRoles } from "@/components/milk/roles";

export default function MilkRolesPage() {
  return (
    <MilkPage money title="Role preview" description="Which Milk pages each login gets. A preview only: no login or permission changes here.">
      {() => <MilkRoles />}
    </MilkPage>
  );
}
