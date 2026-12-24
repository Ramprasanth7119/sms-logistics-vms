/**
 * The clients offered in every client dropdown, in this order (owner's request, 2026-12-19; Milk
 * added beside Apollo on 2026-12-22, so it is a main client and no longer a 3PL one). `names`
 * are the customer names that count as that client, best match first. Other customers stay in the
 * data and on their trips; they are only not offered. This list is the one place to change it.
 */
export const CLIENTS = [
  { label: "MRF", names: ["MRF"] },
  { label: "Apollo", names: ["APOLLO TYRES", "APOLLO"] },
  { label: "Apollo DC", names: ["APOLLO DC", "APOLLO TYRES DC"] },
  { label: "Milk", names: ["MILK"] },
] as const;

export interface ClientOption {
  id: string;
  label: string;
}

/** Names compared without case, extra spaces or dashes. */
export const sameName = (name: string) => name.trim().toUpperCase().replace(/[\s-]+/g, " ");

/** The customers that are clients, one per client, in the order of CLIENTS. */
export function pickClients(customers: readonly { id: string; name: string }[]): ClientOption[] {
  return CLIENTS.flatMap(({ label, names }) => {
    for (const name of names) {
      const hit = customers.find((c) => sameName(c.name) === name);
      if (hit) return [{ id: hit.id, label }];
    }
    return [];
  });
}

/** The main client a typed name means, in any of its spellings ("Apollo" is APOLLO TYRES), or null. */
export const mainClientLabel = (name: string): string | null => CLIENTS.find((c) => (c.names as readonly string[]).includes(sameName(name)))?.label ?? null;

/** The customer a typed name means: the main client in any spelling, else the one with the same name. */
export function findClient<T extends { id: string; name: string }>(customers: readonly T[], name: string): T | undefined {
  const label = mainClientLabel(name);
  const id = label ? pickClients(customers).find((c) => c.label === label)?.id : undefined;
  return customers.find((c) => (label ? c.id === id : sameName(c.name) === sameName(name)));
}

/** The customers that are not one of CLIENTS: 3PL (external) ones, who come a few times a month. */
export function pickExternal(customers: readonly { id: string; name: string }[]): ClientOption[] {
  const main = new Set(pickClients(customers).map((c) => c.id));
  return customers.filter((c) => !main.has(c.id)).map((c) => ({ id: c.id, label: c.name }));
}
