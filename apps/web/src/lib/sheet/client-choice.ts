/**
 * The one "Client" choice: MRF, Apollo, Apollo DC, or 3PL (external client). A client sets the
 * trip's customer and thirdParty false; 3PL sets thirdParty true, with an optional other customer.
 * Pure mapping, unit tested in client-choice.test.ts.
 */
export const EXTERNAL = "3pl";

/** The list filter: a client filters by customerId, 3PL by thirdParty, "" is everything. */
export function choiceFilter(choice: string): { customerId?: string; thirdParty?: "true" } {
  if (!choice) return {};
  return choice === EXTERNAL ? { thirdParty: "true" } : { customerId: choice };
}

/** What the select shows for a trip: 3PL, else its customer (also an older, unlisted one). */
export function choiceOf(trip: { thirdParty?: boolean | null; customer?: { id: string } | null }): string {
  return trip.thirdParty ? EXTERNAL : (trip.customer?.id ?? "");
}

/** The trip fields a choice sets. `external` is the optional other customer of a 3PL trip. */
export function choiceFields(choice: string, external = ""): { customerId: string | null; thirdParty: boolean } {
  return choice === EXTERNAL ? { customerId: external || null, thirdParty: true } : { customerId: choice || null, thirdParty: false };
}
