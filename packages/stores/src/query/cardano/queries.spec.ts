import { CardanoQueriesStore } from "./queries";
import type {
  CardanoFinancialSnapshot,
  CardanoFinancialContext,
} from "./types";
const context = (vaultId = "A", revision = "1"): CardanoFinancialContext => ({
  vaultId,
  revision,
  chainId: "cardano-preview",
  accountIndex: 0,
  address: "addr_test1public",
});
const snapshot = (vaultId = "A"): CardanoFinancialSnapshot => ({
  owner: {
    bootId: "boot",
    vaultId,
    accountIndex: 0,
    fullChainId: "cardano-preview",
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    runtimeGeneration: 1,
    configGeneration: 1,
  },
  address: "addr_test1public",
  available: "42",
  total: "42",
  assets: [],
  metadataState: "available",
});
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
test("delayed A cannot publish after A→B→A", async () => {
  const pending: ((v: CardanoFinancialSnapshot) => void)[] = [];
  const store = new CardanoQueriesStore(
    () => new Promise((r) => pending.push(r))
  );
  store.setContext(context());
  store.setContext(context("B", "2"));
  store.setContext(context("A", "3"));
  pending[0](snapshot());
  pending[1](snapshot("B"));
  await settle();
  expect(store.snapshot).toBeUndefined();
  expect(store.state).toBe("loading");
  pending[2](snapshot());
  await settle();
  expect(store.snapshot?.available).toBe("42");
});
test("lock clears immediately; pending failure cannot replace new owner", async () => {
  let reject!: (e: Error) => void;
  const store = new CardanoQueriesStore(
    () =>
      new Promise((_, r) => {
        reject = r;
      })
  );
  store.setContext(context());
  store.setContext(undefined);
  reject(new Error("private provider details"));
  await settle();
  expect(store.state).toBe("idle");
  expect(store.snapshot).toBeUndefined();
  expect(store.error).toBeUndefined();
});
test("reject wrong authoritative owner and never fabricate zero", async () => {
  const store = new CardanoQueriesStore(async () => snapshot("B"));
  store.setContext(context());
  await settle();
  expect(store.state).toBe("error");
  expect(store.snapshot).toBeUndefined();
  expect(store.error).toContain("unavailable");
});
test("refresh clears previous snapshot on config failure and recovers", async () => {
  let fail = false;
  const store = new CardanoQueriesStore(async () => {
    if (fail) throw new Error("credential");
    return snapshot();
  });
  store.setContext(context());
  await settle();
  expect(store.state).toBe("ready");
  fail = true;
  const refresh = store.refresh();
  expect(store.snapshot).toBeUndefined();
  await refresh;
  expect(store.state).toBe("error");
  expect(store.error).not.toContain("credential");
  fail = false;
  await store.refresh();
  expect(store.state).toBe("ready");
});

test("G7 financial suspension drops snapshots, blocks refresh IO and fences late old work", async () => {
  const pending: ((r: CardanoFinancialSnapshot) => void)[] = [];
  const read = jest.fn(
    () => new Promise<CardanoFinancialSnapshot>((r) => pending.push(r))
  );
  const store = new CardanoQueriesStore(read);
  store.setContext(context());
  pending[0](snapshot());
  await settle();
  expect(store.snapshot).toBeDefined();
  const old = store.refresh();
  store.suspend();
  expect(store.snapshot).toBeUndefined();
  expect(store.state).toBe("idle");
  expect(store.error).toBeUndefined();
  await store.refresh();
  expect(read).toHaveBeenCalledTimes(2);
  pending[1](snapshot());
  await old;
  expect(store.snapshot).toBeUndefined();
  store.setContext({ ...context(), revision: "revalidated" });
  pending[2](snapshot());
  await settle();
  expect(store.snapshot?.available).toBe("42");
  store.dispose();
});
