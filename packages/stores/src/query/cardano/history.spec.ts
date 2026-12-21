import { autorun } from "mobx";
import { CardanoHistoryStore } from "./history";
import type { CardanoTxHistoryResponse } from "@keplr-wallet/background";
const context = {
  vaultId: "A",
  chainId: "cardano-preview",
  accountIndex: 0,
  address: "addr_test",
  revision: "1",
};
const dto: CardanoTxHistoryResponse = {
  owner: {
    bootId: "boot",
    vaultId: "A",
    fullChainId: "cardano-preview",
    accountIndex: 0,
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    runtimeGeneration: 1,
    configGeneration: 1,
  },
  items: [],
  state: "empty_valid",
  isSettled: true,
  mightHaveMore: false,
  hasDegradedItems: false,
};
test("history context is observable before a first snapshot and setContext does not add autorun dependencies", () => {
  const store = new CardanoHistoryStore();
  const observed: (string | undefined)[] = [];
  const stop = autorun(() => {
    observed.push(store.contextKey);
  });
  store.setContext(context);
  store.setContext(undefined);
  expect(observed.length).toBe(3);
  let setterRuns = 0;
  const stopSetter = autorun(() => {
    setterRuns++;
    store.setContext(context);
  });
  store.setContext(undefined);
  expect(setterRuns).toBe(1);
  stop();
  stopSetter();
});
test("history A→B→A ignores delayed old snapshot and owner mismatch cannot publish", async () => {
  const pending: ((r: CardanoTxHistoryResponse) => void)[] = [];
  const store = new CardanoHistoryStore(
    () => new Promise((r) => pending.push(r))
  );
  store.setContext(context);
  const first = store.refresh();
  store.setContext({ ...context, vaultId: "B", revision: "2" });
  store.setContext({ ...context, revision: "3" });
  const last = store.refresh();
  pending[0](dto);
  await first;
  expect(store.snapshot).toBeUndefined();
  pending[1]({ ...dto, owner: { ...dto.owner, vaultId: "B" } });
  await last;
  expect(store.snapshot).toBeUndefined();
  expect(store.error).toBeDefined();
});
test("history pagination visibility arguments and lock invalidate outstanding work", async () => {
  const read = jest.fn(async () => dto);
  const store = new CardanoHistoryStore(read);
  store.setContext(context);
  await store.refresh(true, false);
  expect(read).toHaveBeenCalledWith("cardano-preview", true, false);
  expect(store.captureKey).toContain('"configGeneration":1');
  store.dispose();
  expect(store.snapshot).toBeUndefined();
});

test("revision refresh clears/fences old read but preserves capture after fresh same-owner response", async () => {
  const pending: ((v: CardanoTxHistoryResponse) => void)[] = [];
  const store = new CardanoHistoryStore(
    () => new Promise((r) => pending.push(r))
  );
  store.setContext(context);
  const initial = store.refresh();
  pending[0](dto);
  await initial;
  const captured = store.captureKey,
    oldContext = store.contextKey;
  const old = store.refresh();
  store.setContext({ ...context, revision: "2" });
  expect(store.contextKey).not.toBe(oldContext);
  expect(store.snapshot).toBeUndefined();
  pending[1]({ ...dto, owner: { ...dto.owner, configGeneration: 99 } });
  await old;
  expect(store.snapshot).toBeUndefined();
  const fresh = store.refresh();
  pending[2](dto);
  await fresh;
  expect(store.captureKey).toBe(captured);
  const poll = store.refresh();
  pending[3](dto);
  await poll;
  expect(store.captureKey).toBe(captured);
});
test.each([
  "vaultId",
  "chainId",
  "accountIndex",
  "address",
  "undefined",
  "dispose",
])(
  "local %s ABA never revives captured key even with fresh identical backend owner",
  async (dimension) => {
    const store = new CardanoHistoryStore(async () => dto);
    store.setContext(context);
    await store.refresh();
    const captured = store.captureKey;
    if (dimension === "dispose") store.dispose();
    else if (dimension === "undefined") store.setContext(undefined);
    else
      store.setContext({
        ...context,
        [dimension]: dimension === "accountIndex" ? 1 : "different",
      });
    store.setContext({ ...context, revision: "3" });
    await store.refresh();
    expect(store.snapshot).toEqual(dto);
    expect(store.captureKey).toBeDefined();
    expect(store.captureKey).not.toBe(captured);
    const next = store.captureKey;
    await store.refresh();
    expect(store.captureKey).toBe(next);
  }
);
test.each([
  "bootId",
  "authorityRevision",
  "vaultSessionEpoch",
  "selectionEpoch",
  "runtimeGeneration",
  "configGeneration",
] as const)(
  "full backend %s mutation retires capture without foreground semantic change",
  async (field) => {
    let response = dto;
    const store = new CardanoHistoryStore(async () => response);
    store.setContext(context);
    await store.refresh();
    const captured = store.captureKey;
    response = {
      ...dto,
      owner: { ...dto.owner, [field]: field === "bootId" ? "next-boot" : 2 },
    };
    await store.refresh();
    expect(store.snapshot).toEqual(response);
    expect(store.captureKey).not.toBe(captured);
  }
);
test.each(["vaultId", "fullChainId", "accountIndex"] as const)(
  "mismatched backend %s cannot publish",
  async (field) => {
    const response = {
      ...dto,
      owner: {
        ...dto.owner,
        [field]: field === "accountIndex" ? 1 : "different",
      },
    };
    const store = new CardanoHistoryStore(async () => response);
    store.setContext(context);
    await store.refresh();
    expect(store.snapshot).toBeUndefined();
    expect(store.captureKey).toBeUndefined();
    expect(store.error).toBeDefined();
  }
);

test("G7 suspension fences old history, blocks visible/hidden IO and recovers same capture only from fresh owner data", async () => {
  const pending: ((r: CardanoTxHistoryResponse) => void)[] = [];
  const read = jest.fn(
    () => new Promise<CardanoTxHistoryResponse>((r) => pending.push(r))
  );
  const store = new CardanoHistoryStore(read);
  store.setContext(context);
  const first = store.refresh();
  pending[0](dto);
  await first;
  const captured = store.captureKey;
  const old = store.refresh();
  store.suspend();
  expect(store.snapshot).toBeUndefined();
  expect(store.contextKey).toBeUndefined();
  expect(store.captureKey).toBeUndefined();
  expect(store.loading).toBe(false);
  await store.refresh();
  await store.refresh(true, false);
  expect(read).toHaveBeenCalledTimes(2);
  pending[1](dto);
  await old;
  expect(store.snapshot).toBeUndefined();
  store.setContext({ ...context, revision: "revalidated" });
  expect(store.captureKey).toBeUndefined();
  const fresh = store.refresh();
  pending[2](dto);
  await fresh;
  expect(store.captureKey).toBe(captured);
});

test.each([
  "bootId",
  "authorityRevision",
  "vaultSessionEpoch",
  "selectionEpoch",
  "configGeneration",
  "runtimeGeneration",
] as const)(
  "G7 suspended fresh %s owner invalidates old capture",
  async (field) => {
    let response = dto;
    const store = new CardanoHistoryStore(async () => response);
    store.setContext(context);
    await store.refresh();
    const captured = store.captureKey;
    store.suspend();
    response = {
      ...dto,
      owner: { ...dto.owner, [field]: field === "bootId" ? "new-boot" : 99 },
    };
    store.setContext({ ...context, revision: "fresh" });
    await store.refresh();
    expect(store.captureKey).not.toBe(captured);
  }
);

test("G7 hard undefined and dispose during suspension cannot revive same-owner capture", async () => {
  for (const revoke of ["undefined", "dispose"]) {
    const store = new CardanoHistoryStore(async () => dto);
    store.setContext(context);
    await store.refresh();
    const captured = store.captureKey;
    store.suspend();
    if (revoke === "dispose") store.dispose();
    else store.setContext(undefined);
    store.setContext(context);
    await store.refresh();
    expect(store.captureKey).not.toBe(captured);
  }
});
