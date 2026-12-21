import { reconcileFailedAccountSwitch } from "./approve-switch-rollback";

/** The background selection command stages any required registered fallback and
 * commits the wallet under its own queues. The frontend only reconciles its ACK. */
export async function ensureCompatibleChainForUpcomingWallet(owners: {
  selectWallet(): Promise<unknown>;
  refreshWallet(): Promise<unknown>;
  refreshNetwork(): Promise<"applied" | "retry-scheduled">;
}): Promise<"applied" | "retry-scheduled"> {
  try {
    await owners.selectWallet();
  } catch (error) {
    // An unconfirmed ACK may follow a commit. Read current authority; never
    // restore an old wallet/index or infer permission to compensate.
    await reconcileFailedAccountSwitch(owners);
    throw error;
  }
  try {
    return await owners.refreshNetwork();
  } catch {
    return "retry-scheduled";
  }
}
