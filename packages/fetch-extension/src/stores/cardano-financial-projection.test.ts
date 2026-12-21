import { observable, runInAction } from "mobx";
import { writeFileSync } from "fs";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import { CardanoQueriesStore } from "@keplr-wallet/stores";
import {
  GetCosmosKeysForEachVaultSettledMsg,
  GetKeyRingStatusMsg,
  KeyInfo,
  VaultKeyResponses,
  CardanoTxHistoryResponse,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "./address-cache-sync-manager";
import { walletPickerContextKey } from "../utils/wallet-picker-address-sync";
import { startCardanoFinancialProjection } from "./cardano-financial-projection";

const info = (): KeyInfo => ({
  id: "A",
  name: "Public synthetic wallet",
  type: "mnemonic",
  isSelected: true,
  insensitive: {
    bip44Path: { account: 0 },
    cardano: { capability: "supported" },
  },
});
const address = "addr_test1public";
const owner = {
  bootId: "boot",
  vaultId: "A",
  fullChainId: "cardano-preview",
  accountIndex: 0,
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  configGeneration: 1,
  runtimeGeneration: 1,
};
const dto: CardanoTxHistoryResponse = {
  owner,
  items: [],
  state: "empty_valid",
  isSettled: true,
  mightHaveMore: false,
  hasDegradedItems: false,
};
const rows = (settledAddress = address): VaultKeyResponses =>
  [
    {
      vaultId: "A",
      status: "fulfilled",
      value: {
        vaultId: "A",
        bech32Address: settledAddress,
        ethereumHexAddress: "",
      },
    },
  ] as VaultKeyResponses;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const traces: Record<string, unknown[]> = {};
afterEach(() => {
  if (process.env["CARDANO_PROJECTION_TRACE"])
    writeFileSync(
      process.env["CARDANO_PROJECTION_TRACE"],
      JSON.stringify(traces, null, 2) + "\n"
    );
});
async function setup(label: string) {
  let infos = [info()];
  let status = "unlocked";
  let settledAddress = address;
  let delay = false;
  let release: (() => void) | undefined;
  let reads = 0;
  const trace: Record<string, unknown>[] = [];
  traces[label] = trace;
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg) {
        const response = {
          status,
          keyInfos: JSON.parse(JSON.stringify(infos)),
          needMigration: false,
          isMigrating: false,
        };
        trace.push({ phase: "actual-status-response", response });
        return response;
      }
      if (msg instanceof GetCosmosKeysForEachVaultSettledMsg) {
        reads++;
        trace.push({ phase: "actual-settled-request", msg });
        if (delay) await new Promise<void>((resolve) => (release = resolve));
        const response = rows(settledAddress);
        trace.push({ phase: "actual-settled-response", response });
        return response;
      }
      throw new Error("Unexpected message");
    }),
  } as MessageRequester;
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: jest.fn() },
    requester
  );
  await keyRingStore.waitUntilInitialized();
  const chainStore = observable({
    current: { chainId: "cardano-preview", features: ["cardano"] },
    projectionReady: true,
    acceptedRevision: 1,
  });
  const addressCacheSyncManager = new AddressCacheSyncManager(
    chainStore,
    keyRingStore,
    requester
  );
  const cardanoQueriesStore = new CardanoQueriesStore(
    async () => ({
      owner,
      address,
      available: "42",
      total: "42",
      assets: [],
      metadataState: "available",
    }),
    async () => dto
  );
  const root = {
    keyRingStore,
    chainStore,
    addressCacheSyncManager,
    cardanoQueriesStore,
  };
  const identities = new WeakMap<object, number>();
  let identity = 0;
  const id = (object: object) => {
    if (!identities.has(object)) identities.set(object, ++identity);
    return identities.get(object);
  };
  const record = (phase: string, gates: Record<string, unknown> = {}) => {
    const captureKey = cardanoQueriesStore.history.captureKey;
    trace.push({
      phase,
      ...JSON.parse(JSON.stringify(gates)),
      rootIdentity: id(root),
      historyIdentity: id(cardanoQueriesStore.history),
      payloadJSON: JSON.stringify(keyRingStore.keyInfos),
      sourceContextKey: walletPickerContextKey(
        chainStore.current.chainId,
        keyRingStore.keyInfos,
        keyRingStore.status
      ),
      historyContextKey: cardanoQueriesStore.history.contextKey ?? null,
      captureKey: captureKey ?? null,
      captureGeneration: captureKey ? Number(captureKey.split("|")[0]) : null,
      fullOwner: cardanoQueriesStore.history.snapshot?.owner ?? null,
      financialState: cardanoQueriesStore.state,
      historySnapshotPresent: !!cardanoQueriesStore.history.snapshot,
      suspended: cardanoQueriesStore.isSuspended,
    });
  };
  const stop = startCardanoFinancialProjection(root, record);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (
      addressCacheSyncManager.rows["A"]?.state === "ready" &&
      cardanoQueriesStore.history.contextKey
    )
      break;
    await flush();
  }
  expect(addressCacheSyncManager.rows["A"]).toEqual({
    vaultId: "A",
    address,
    state: "ready",
  });
  expect(cardanoQueriesStore.history.contextKey).toBeDefined();
  await cardanoQueriesStore.history.refresh();
  expect(cardanoQueriesStore.history.snapshot?.owner).toEqual(owner);
  expect(cardanoQueriesStore.history.captureKey).toBeDefined();
  record("initial-ready");
  return {
    root,
    trace,
    record,
    reads: () => reads,
    refresh: async (rename = false) => {
      delay = rename;
      infos = [
        rename ? { ...info(), name: "Benign public display rename" } : info(),
      ];
      record("before-actual-key-info-refresh");
      await keyRingStore.refreshKeyRingStatus();
      await flush();
      record("after-actual-key-info-refresh-before-settled");
    },
    publish: async (next: KeyInfo[], nextStatus = "unlocked") => {
      infos = next;
      status = nextStatus;
      await keyRingStore.refreshKeyRingStatus();
      await flush();
    },
    settle: async (nextAddress = address) => {
      settledAddress = nextAddress;
      release?.();
      await flush();
      await cardanoQueriesStore.history.refresh();
      record("after-fresh-owner-checked-history");
    },
    dispose: () => {
      stop();
      addressCacheSyncManager.dispose();
      cardanoQueriesStore.dispose();
    },
  };
}

test("G7 equivalent actual key-info payload preserves semantic capture after fresh history", async () => {
  const f = await setup("equivalent-payload");
  try {
    const captured = f.root.cardanoQueriesStore.history.captureKey;
    const reads = f.reads();
    const refreshStart = f.trace.length;
    await f.refresh();
    await f.settle();
    expect(f.reads()).toBe(reads);
    expect(f.root.cardanoQueriesStore.history.captureKey).toBe(captured);
    expect(
      f.trace
        .slice(refreshStart)
        .filter((e) => e["phase"] === "after")
        .every((e) => e["historyContextKey"])
    ).toBe(true);
  } finally {
    f.dispose();
  }
});

test("G7 actual benign nonidentity key-info refresh preserves captured details after delayed settled revalidation", async () => {
  const f = await setup("benign-nonidentity-revalidation");
  try {
    const captured = f.root.cardanoQueriesStore.history.captureKey;
    await f.refresh(true);
    expect(f.root.addressCacheSyncManager.rows["A"].state).toBe("loading");
    expect(f.root.cardanoQueriesStore.history.snapshot).toBeUndefined();
    expect(f.root.cardanoQueriesStore.history.contextKey).toBeUndefined();
    await f.settle();
    expect(f.root.cardanoQueriesStore.history.snapshot?.owner).toEqual(owner);
    // Same route may recover only after current owner-checked data returns.
    expect(f.root.cardanoQueriesStore.history.captureKey).toBe(captured);
  } finally {
    f.dispose();
  }
});

test.each([
  "lock",
  "delete",
  "vault",
  "family",
  "path",
  "account",
  "chain",
  "network-authority",
  "unsupported",
  "invalid-account",
])(
  "G7 actual consumer %s during suspension hard revokes prior capture after repopulation",
  async (transition) => {
    const f = await setup("suspended-transition-" + transition);
    try {
      const captured = f.root.cardanoQueriesStore.history.captureKey;
      await f.refresh(true);
      expect(f.root.cardanoQueriesStore.isSuspended).toBe(true);
      const changed = info();
      switch (transition) {
        case "lock":
          await f.publish([changed], "locked");
          break;
        case "delete":
          await f.publish([]);
          break;
        case "vault":
          await f.publish([{ ...changed, id: "B" }]);
          break;
        case "family":
          runInAction(() => {
            f.root.chainStore.current.features = ["cosmos"];
          });
          break;
        case "path":
          changed.insensitive["bip44Path"] = { account: 0, change: 1 };
          await f.publish([changed]);
          break;
        case "account":
          changed.insensitive["bip44Path"] = { account: 1 };
          await f.publish([changed]);
          break;
        case "unsupported":
          changed.insensitive["cardano"] = { capability: "unsupported" };
          await f.publish([changed]);
          break;
        case "invalid-account":
          changed.insensitive["bip44Path"] = { account: -1 };
          await f.publish([changed]);
          break;
        case "chain":
          runInAction(() => {
            f.root.chainStore.current.chainId = "cardano-preprod";
          });
          break;
        case "network-authority":
          runInAction(() => {
            f.root.chainStore.acceptedRevision++;
          });
          break;
      }
      expect(f.root.cardanoQueriesStore.history.snapshot).toBeUndefined();
      runInAction(() => {
        f.root.chainStore.current.chainId = "cardano-preview";
        f.root.chainStore.current.features = ["cardano"];
      });
      await f.publish([info()]);
      await f.settle();
      expect(f.root.cardanoQueriesStore.history.snapshot?.owner).toEqual(owner);
      expect(f.root.cardanoQueriesStore.history.captureKey).not.toBe(captured);
    } finally {
      f.dispose();
    }
  }
);

test("G7 actual settled address A→B→A cannot revive old capture after fresh same backend owner", async () => {
  const f = await setup("actual-settled-address-ABA");
  try {
    const captured = f.root.cardanoQueriesStore.history.captureKey;
    await f.refresh(true);
    await f.settle("different-public-address");
    expect(f.root.cardanoQueriesStore.history.captureKey).not.toBe(captured);
    await f.publish([info()]);
    await f.settle(address);
    expect(f.root.cardanoQueriesStore.history.snapshot?.owner).toEqual(owner);
    expect(f.root.cardanoQueriesStore.history.captureKey).not.toBe(captured);
  } finally {
    f.dispose();
  }
});
