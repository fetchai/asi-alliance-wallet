import type {
  SignSwitchContext,
  SignSwitchOwnerStamp,
} from "@keplr-wallet/background/build/chains/messages";
import {
  SignTicketUiCache,
  resolveTicketValidWithEpochRetry,
} from "./sign-ticket-ui-cache";

export function sameOwner(
  a: SignSwitchOwnerStamp,
  b: SignSwitchOwnerStamp
): boolean {
  return (
    a.bootId === b.bootId &&
    a.vaultId === b.vaultId &&
    a.accountIndex === b.accountIndex &&
    a.identityRevision === b.identityRevision &&
    a.vaultSessionEpoch === b.vaultSessionEpoch
  );
}
/** Ordered authority→ticket; false re-reads authority, never trusts projected UI. */
export async function readFreshSignTicket(
  cache: SignTicketUiCache,
  expected: SignSwitchContext,
  readContext: () => Promise<SignSwitchContext>,
  readTicket: () => Promise<boolean>,
  current: () => boolean
): Promise<boolean> {
  return resolveTicketValidWithEpochRetry(
    cache,
    async () => {
      const context = await readContext();
      if (
        !current() ||
        !sameOwner(expected.owner, context.owner) ||
        expected.selection.chainId !== context.selection.chainId ||
        expected.selection.revision !== context.selection.revision
      )
        return false;
      const valid = await readTicket();
      if (!current()) return false;
      if (!valid) {
        await readContext();
        return false;
      }
      return true;
    },
    current
  );
}
/** Sticky cache values cannot satisfy either of the two fresh reads. */
export async function requireTwoFreshSignTickets(
  read: () => Promise<boolean>,
  current: () => boolean
): Promise<void> {
  if (
    !current() ||
    !(await read()) ||
    !current() ||
    !(await read()) ||
    !current()
  )
    throw Error("Network context changed. Review a new transaction.");
}
