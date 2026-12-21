/** Reconcile an unconfirmed approval outcome from the current owners. A failed
 * ACK can follow a committed write, so old wallet IDs/indices are never restored. */
export async function reconcileFailedAccountSwitch(owners: {
  refreshWallet(): Promise<unknown>;
  refreshNetwork(): Promise<unknown>;
}): Promise<"refreshed" | "pending"> {
  const results = await Promise.allSettled([
    owners.refreshWallet(),
    owners.refreshNetwork(),
  ]);
  return results.every((result) => result.status === "fulfilled")
    ? "refreshed"
    : "pending";
}
