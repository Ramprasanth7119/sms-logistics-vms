import "../../design-system/ds.css";
import "@/components/analytics/analytics.css";
import { FleetOverview } from "@/components/dashboard/fleet-overview";

/** Home dashboard: the Fleet overview, built from the design system's kit (its styles are scoped to .ds). */
export default function DashboardPage() {
  return <FleetOverview />;
}
