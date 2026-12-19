/** What can still be settled or returned: outstanding less what waits for approval, to the paisa. */
export function leftToSettle(balance: { outstanding: string; pending: string } | null | undefined): number {
  if (!balance) return 0;
  return Math.max(0, Math.round(Number(balance.outstanding) * 100) - Math.round(Number(balance.pending) * 100)) / 100;
}
