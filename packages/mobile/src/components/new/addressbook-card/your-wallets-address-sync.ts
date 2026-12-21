import {
  GetCosmosKeysForEachVaultSettledMsg,
  KeyInfo,
  VaultKeyResponses,
} from "@keplr-wallet/background";
import { BACKGROUND_PORT, MessageRequester } from "@keplr-wallet/router";

/**
 * Chain-scoped "Your Wallets" address reads for the mobile address
 * book, on the keyring-cosmos API.
 *
 * The removed `ListAccountsMsg` returned one positionally-indexed account
 * list; the mobile address book then zipped it against
 * `keyRingStore.multiKeyStoreInfo` by index, so a wallet added/removed while
 * the request was in flight could bind one wallet's address to another
 * wallet's row. The replacement is the internal, identity-bound read
 * `GetCosmosKeysForEachVaultSettledMsg(chainId, vaultIds)`
 * (packages/background/src/keyring-cosmos/messages.ts, registered by the
 * background init; the handler requires an internal env, which
 * mobile's `RNMessageRequesterInternal` provides via `RNEnv.produceEnv`).
 * Every row carries its own `vaultId`, so results are keyed by vaultId and
 * never by position (the precedent is
 * packages/fetch-extension/src/pages-new/contact-book/your-wallets.tsx).
 *
 * Staleness rule (never bind an approval/address to the wrong owner or
 * chain): a response is only usable when it is still for
 * the chain being composed AND every vaultId it claims is still a real vault.
 * A late response after a chain switch, a wallet add/delete or a modal close
 * is dropped here, before the UI can show or select it.
 */

export type YourWalletsAddressRow =
  | { state: "loading" }
  | { state: "ready"; address: string }
  | { state: "error" };

export type YourWalletsAddressRows = Record<string, YourWalletsAddressRow>;

/**
 * The identity captured when the read is dispatched: the chain the addresses
 * are for, and the exact vault ids being listed (never an index list).
 */
export interface YourWalletsAddressSnapshot {
  chainId: string;
  vaultIds: string[];
}

/**
 * Live context at application time. `undefined` means the consumer is gone
 * (modal closed / component unmounted).
 */
export interface YourWalletsAddressCurrent {
  chainId: string;
  keyInfos: readonly KeyInfo[];
}

/**
 * Snapshot of the currently-listed wallets for one chain: every vault except
 * the selected one, keyed by the `KeyInfo.id` (= vaultId).
 */
export function makeYourWalletsAddressSnapshot(
  chainId: string,
  keyInfos: readonly KeyInfo[]
): YourWalletsAddressSnapshot {
  const seen = new Set<string>();
  const vaultIds: string[] = [];
  for (const keyInfo of keyInfos) {
    if (keyInfo.isSelected) {
      continue;
    }
    if (seen.has(keyInfo.id)) {
      continue;
    }
    seen.add(keyInfo.id);
    vaultIds.push(keyInfo.id);
  }
  return { chainId, vaultIds };
}

function snapshotVaultIds(snapshot: YourWalletsAddressSnapshot): Set<string> {
  return new Set(snapshot.vaultIds);
}

/**
 * Whole-response staleness guard: the response may only be published while
 * the composition is still on the same chain and the consumer still exists.
 */
export function isYourWalletsAddressSnapshotCurrent(
  snapshot: YourWalletsAddressSnapshot,
  current: YourWalletsAddressCurrent | undefined
): boolean {
  if (!current) {
    return false;
  }
  return current.chainId === snapshot.chainId;
}

function rowFromVaultKeyResponse(
  row: VaultKeyResponses[number],
  chainId: string
): YourWalletsAddressRow {
  const key = row.status === "fulfilled" ? row.value : row.cached;
  const address = (
    chainId.startsWith("eip155:") ? key?.ethereumHexAddress : key?.bech32Address
  )?.trim();
  return address ? { state: "ready", address } : { state: "error" };
}

/**
 * Dispatch one chain-scoped, vaultId-exact address read and return the rows
 * keyed by vaultId, or `null` when the response became stale:
 *  - the chain being composed changed while the read was in flight,
 *  - the consumer was closed while the read was in flight,
 *  - a row claims a vaultId that was not part of the dispatched snapshot
 *    (such rows are dropped; surviving rows keep their own vaultId binding),
 *  - a snapshot vault was deleted while the read was in flight (its row is
 *    dropped; the rest stay bound to their own vaultIds).
 *
 * `getCurrent` is evaluated only after the response settles, exactly like the
 * approval-layer late-response guard it mirrors.
 */
export async function syncYourWalletsAddresses(
  requester: MessageRequester,
  snapshot: YourWalletsAddressSnapshot,
  getCurrent: () => YourWalletsAddressCurrent | undefined
): Promise<YourWalletsAddressRows | null> {
  const rows: YourWalletsAddressRows = {};
  for (const vaultId of snapshot.vaultIds) {
    rows[vaultId] = { state: "loading" };
  }

  let responses: VaultKeyResponses;
  let transportFailure = false;
  try {
    responses = await requester.sendMessage(
      BACKGROUND_PORT,
      new GetCosmosKeysForEachVaultSettledMsg(
        snapshot.chainId,
        snapshot.vaultIds
      )
    );
  } catch {
    responses = [];
    transportFailure = true;
  }

  const current = getCurrent();
  if (!isYourWalletsAddressSnapshotCurrent(snapshot, current)) {
    // Stale chain / closed consumer: nothing may be published.
    return null;
  }

  const requestedVaultIds = snapshotVaultIds(snapshot);
  const liveVaultIds = new Set(
    (current as YourWalletsAddressCurrent).keyInfos.map((keyInfo) => keyInfo.id)
  );

  // A vault deleted mid-flight keeps no row at all: nothing can be bound to
  // a vaultId the keyInfos projection no longer publishes.
  for (const vaultId of Object.keys(rows)) {
    if (!liveVaultIds.has(vaultId)) {
      delete rows[vaultId];
    }
  }

  if (transportFailure) {
    for (const vaultId of snapshot.vaultIds) {
      if (liveVaultIds.has(vaultId)) {
        rows[vaultId] = { state: "error" };
      }
    }
    return rows;
  }

  // Identity binding: a row is applied only for its own vaultId, and only
  // while that vault is still part of the keyInfos projection.
  for (const row of responses) {
    if (!requestedVaultIds.has(row.vaultId) || !liveVaultIds.has(row.vaultId)) {
      continue;
    }
    rows[row.vaultId] = rowFromVaultKeyResponse(row, snapshot.chainId);
  }

  for (const vaultId of snapshot.vaultIds) {
    if (rows[vaultId]?.state === "loading") {
      // The read always settles every requested vault; an unsettled
      // row for a still-live vault is an error, never a stale address.
      rows[vaultId] = { state: "error" };
    }
  }

  return rows;
}
