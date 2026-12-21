import {
  CardanoTxHistoryStore,
  CARDANO_TX_HISTORY_STORE_VERSION,
} from "./tx-history-store";
import { MemoryKVStore } from "@keplr-wallet/common";
const owner = {
  vaultId: "vault-A",
  fullChainId: "cardano-preview",
  accountIndex: 0,
};
test("versioned full-owner key never queries legacy snapshot", async () => {
  const kv = new MemoryKVStore("history");
  const get = jest.spyOn(kv, "get");
  const store = new CardanoTxHistoryStore(kv);
  expect(await store.get(owner)).toBeUndefined();
  expect(get).toHaveBeenCalledWith(
    `cardano.txHistory.v${CARDANO_TX_HISTORY_STORE_VERSION}:${JSON.stringify([
      owner.vaultId,
      owner.fullChainId,
      owner.accountIndex,
    ])}`
  );
  expect(get).toHaveBeenCalledTimes(1);
});
test("writes same versioned full-owner key; restart/account/chain isolated", async () => {
  const kv = new MemoryKVStore("history");
  const store = new CardanoTxHistoryStore(kv);
  const snapshot = { items: [], mightHaveMore: true, savedAt: 1 };
  const set = jest.spyOn(kv, "set");
  await store.set(owner, snapshot);
  expect(set).toHaveBeenCalledWith(
    `cardano.txHistory.v${CARDANO_TX_HISTORY_STORE_VERSION}:${JSON.stringify([
      owner.vaultId,
      owner.fullChainId,
      owner.accountIndex,
    ])}`,
    snapshot
  );
  expect(await new CardanoTxHistoryStore(kv).get(owner)).toEqual(snapshot);
  expect(await store.get({ ...owner, accountIndex: 1 })).toBeUndefined();
  expect(
    await store.get({ ...owner, fullChainId: "cardano-mainnet" })
  ).toBeUndefined();
  expect(await store.get({ ...owner, vaultId: "vault-B" })).toBeUndefined();
});
test("cache trims/deduplicates and ignores malformed disk data", async () => {
  const kv = new MemoryKVStore("history");
  const store = new CardanoTxHistoryStore(kv, 1);
  const tx = {
    id: "a".repeat(64),
    status: "confirmed" as const,
    direction: "received" as const,
    amount: "1",
    timestamp: 1,
  };
  await store.set(owner, {
    items: [tx, tx, { ...tx, id: "b".repeat(64), timestamp: 2 }],
    mightHaveMore: true,
    savedAt: 1,
  });
  expect((await store.get(owner))?.items.map((i) => i.id)).toEqual([
    "b".repeat(64),
  ]);
  await kv.set(
    `cardano.txHistory.v${CARDANO_TX_HISTORY_STORE_VERSION}:${JSON.stringify([
      owner.vaultId,
      owner.fullChainId,
      owner.accountIndex,
    ])}`,
    {
      items: [{ ...tx, status: "not-a-status" }],
      mightHaveMore: false,
      savedAt: 1,
    }
  );
  expect(await store.get(owner)).toBeUndefined();
});
