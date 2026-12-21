import { autorun, untracked } from "mobx";
import type { KeyRingStore } from "@keplr-wallet/stores-core";
import type { CardanoQueriesStore } from "@keplr-wallet/stores";
import type { AddressCacheSyncManager } from "./address-cache-sync-manager";

export interface CardanoFinancialProjectionRoot {
  keyRingStore: KeyRingStore;
  chainStore: {
    current: { chainId: string; features?: string[] };
    projectionReady: boolean;
    acceptedRevision: number;
  };
  addressCacheSyncManager: AddressCacheSyncManager;
  cardanoQueriesStore: CardanoQueriesStore;
}

/** The production root observer. Optional trace reads never become dependencies. */
export function startCardanoFinancialProjection(
  root: CardanoFinancialProjectionRoot,
  trace?: (phase: "before" | "after", gates: Record<string, unknown>) => void
): () => void {
  let financialEpoch = 0;
  let primaryIdentity: string | undefined;
  let knownAddress: string | undefined;
  return autorun(() => {
    const selected = root.keyRingStore.selectedKeyInfo;
    const chain = root.chainStore.current;
    const row = selected
      ? root.addressCacheSyncManager.rows[selected.id]
      : undefined;
    const path = selected?.insensitive?.["bip44Path"];
    const accountIndex =
      path && typeof path === "object" ? path["account"] : undefined;
    const record = (phase: "before" | "after") => {
      if (trace)
        untracked(() =>
          trace(phase, {
            status: root.keyRingStore.status,
            keyInfoJSON: JSON.stringify(root.keyRingStore.keyInfos),
            selected: selected
              ? JSON.parse(JSON.stringify(selected))
              : undefined,
            path,
            accountIndex,
            family: chain.features,
            chainId: chain.chainId,
            networkReady: root.chainStore.projectionReady,
            acceptedRevision: root.chainStore.acceptedRevision,
            row: row ? { ...row } : undefined,
            gates: {
              unlocked: root.keyRingStore.status === "unlocked",
              networkReady: root.chainStore.projectionReady,
              cardano: !!chain.features?.includes("cardano"),
              selected: !!selected,
              addressReady: row?.state === "ready",
              numericAccount: typeof accountIndex === "number",
            },
          })
        );
    };
    record("before");
    const unlocked = root.keyRingStore.status === "unlocked";
    const networkReady = root.chainStore.projectionReady;
    const acceptedRevision = root.chainStore.acceptedRevision;
    const capability = selected?.insensitive?.["cardano"];
    const supported =
      selected?.type === "mnemonic" &&
      (!capability ||
        typeof capability !== "object" ||
        capability["capability"] !== "unsupported");
    const identity =
      unlocked &&
      selected &&
      chain.features?.includes("cardano") &&
      supported &&
      typeof accountIndex === "number" &&
      Number.isSafeInteger(accountIndex) &&
      accountIndex >= 0
        ? JSON.stringify({
            vaultId: selected.id,
            chainId: chain.chainId,
            accountIndex,
            path,
            acceptedRevision,
          })
        : undefined;
    untracked(() => {
      if (!identity) {
        primaryIdentity = undefined;
        knownAddress = undefined;
        root.cardanoQueriesStore.setContext(undefined);
        return;
      }
      if (identity !== primaryIdentity) {
        root.cardanoQueriesStore.setContext(undefined);
        primaryIdentity = identity;
        knownAddress = undefined;
      }
      if (row?.address && knownAddress && row.address !== knownAddress) {
        root.cardanoQueriesStore.setContext(undefined);
        knownAddress = row.address;
      }
      if (row?.state === "unsupported") {
        root.cardanoQueriesStore.setContext(undefined);
        knownAddress = undefined;
      } else if (
        networkReady &&
        row?.state === "ready" &&
        row.address &&
        selected &&
        typeof accountIndex === "number"
      ) {
        knownAddress = row.address;
        root.cardanoQueriesStore.setContext({
          vaultId: selected.id,
          chainId: chain.chainId,
          accountIndex,
          address: row.address,
          revision: `${acceptedRevision}:${++financialEpoch}`,
        });
      } else {
        root.cardanoQueriesStore.suspend();
      }
    });
    record("after");
  });
}
