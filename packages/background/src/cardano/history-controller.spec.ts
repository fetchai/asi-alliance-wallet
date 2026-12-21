import {
  CardanoHistoryController,
  CardanoHistoryHost,
} from "./history-controller";
import type { CardanoFinancialOwner } from "./financial-read";
import type { CardanoTxHistoryItem } from "./messages";
const base: CardanoFinancialOwner = {
  bootId: "boot",
  vaultId: "A",
  fullChainId: "cardano-preview",
  accountIndex: 0,
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  runtimeGeneration: 1,
  configGeneration: 1,
};
const item: CardanoTxHistoryItem = {
  id: "a".repeat(64),
  status: "pending",
  receiptStatus: "unknown",
  direction: "sent",
  amount: "100",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
test("detached provider failure retains only captured journal receipt, never false settled empty", async () => {
  const host: CardanoHistoryHost = {
    owner: () => base,
    receipts: async () => [item],
    open: async () => {
      throw Error("offline");
    },
    limited: () => false,
  };
  const controller = new CardanoHistoryController(host);
  const res = await controller.read(base.fullChainId);
  expect(res.items).toEqual([item]);
  expect(res.state).toBe("provider_unavailable");
  expect(res.isSettled).toBe(false);
});
test("delayed A work cannot publish after A→B→A", async () => {
  let owner = { ...base };
  const pending = deferred<{
    items: CardanoTxHistoryItem[];
    mightHaveMore: boolean;
  }>();
  const controller = new CardanoHistoryController({
    owner: () => owner,
    receipts: async () => [],
    limited: () => false,
    open: async () => ({ read: () => pending.promise }),
  });
  const read = controller.read(base.fullChainId);
  const refused = expect(read).rejects.toThrow("revoked");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  owner = { ...base, vaultId: "B", selectionEpoch: 2 };
  controller.invalidate();
  owner = { ...base, selectionEpoch: 3 };
  controller.invalidate();
  pending.resolve({ items: [item], mightHaveMore: false });
  await refused;
});
test("hidden requests retain cached/receipt state without starting provider and resume reads", async () => {
  const read = jest.fn(async () => ({ items: [], mightHaveMore: false }));
  const open = jest.fn(async () => ({ read }));
  const controller = new CardanoHistoryController({
    owner: () => base,
    receipts: async () => [],
    open,
    limited: () => false,
  });
  const hidden = controller.read(base.fullChainId, false, false);
  const visible = controller.read(base.fullChainId);
  expect((await hidden).state).toBe("stale");
  expect(open).not.toHaveBeenCalled();
  expect((await visible).state).toBe("empty_valid");
  expect(read).toHaveBeenCalledTimes(1);
});
test("a page request waits for a pending refresh before reading the next page", async () => {
  const initial = deferred<{
    items: CardanoTxHistoryItem[];
    mightHaveMore: boolean;
  }>();
  const read = jest.fn(async (more: boolean) =>
    more ? { items: [item], mightHaveMore: false } : initial.promise
  );
  const controller = new CardanoHistoryController({
    owner: () => base,
    receipts: async () => [],
    open: async () => ({ read }),
    limited: () => false,
  });
  const refresh = controller.read(base.fullChainId);
  const page = controller.read(base.fullChainId, true);
  expect(controller.read(base.fullChainId, true)).toBe(page);
  await flush();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenNthCalledWith(1, false, expect.any(Function));
  initial.resolve({ items: [], mightHaveMore: true });
  expect((await refresh).items).toEqual([]);
  expect((await page).items).toEqual([item]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenNthCalledWith(2, true, expect.any(Function));
});
test("configuration changes reject active and queued reads", async () => {
  let owner = { ...base };
  const pending = deferred<{
    items: CardanoTxHistoryItem[];
    mightHaveMore: boolean;
  }>();
  const controller = new CardanoHistoryController({
    owner: () => owner,
    receipts: async () => [],
    limited: () => false,
    open: async () => ({ read: () => pending.promise }),
  });
  const a = controller.read(base.fullChainId, true);
  expect(controller.read(base.fullChainId, true)).toBe(a);
  const queued = controller.read(base.fullChainId);
  const refused = expect(a).rejects.toThrow("revoked");
  const queuedRefused = expect(queued).rejects.toThrow("revoked");
  owner = { ...base, configGeneration: 2, runtimeGeneration: 2 };
  controller.invalidate();
  pending.resolve({ items: [], mightHaveMore: false });
  await Promise.all([refused, queuedRefused]);
});

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
it.each(["receipts", "open", "initial", "loadMore"])(
  "C2 %s deadline releases flight, retry succeeds and late work cannot publish or persist",
  async (stage) => {
    jest.useFakeTimers();
    try {
      const late = deferred<any>();
      let stall = true;
      const session = {
        read: jest.fn(async (more: boolean) =>
          stall && (stage === "initial" || (stage === "loadMore" && more))
            ? late.promise
            : { items: [item], mightHaveMore: true }
        ),
      };
      const host: CardanoHistoryHost = {
        owner: () => base,
        receipts: async () =>
          stall && stage === "receipts" ? late.promise : [],
        open: jest.fn(async () =>
          stall && stage === "open" ? late.promise : session
        ),
        limited: () => false,
      };
      const cache = {
        get: jest.fn(async () => undefined),
        set: jest.fn(async () => undefined),
      };
      const controller = new CardanoHistoryController(host, cache as any, 100);
      const pending = controller.read(base.fullChainId, stage === "loadMore");
      await flush();
      await jest.advanceTimersByTimeAsync(100);
      expect(await pending).toMatchObject({
        state: "provider_unavailable",
        isSettled: false,
      });
      stall = false;
      const retry = await controller.read(base.fullChainId);
      expect(retry.items).toEqual([item]);
      expect(cache.set).toHaveBeenCalledTimes(1);
      late.resolve(
        stage === "receipts"
          ? []
          : stage === "open"
          ? { read: async () => ({ items: [], mightHaveMore: false }) }
          : { items: [], mightHaveMore: false }
      );
      await flush();
      expect(cache.set).toHaveBeenCalledTimes(1);
      expect((await controller.read(base.fullChainId)).items).toEqual([item]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  }
);
test("C2 explicit invalidation rejects stalled read immediately and clears deadline timer", async () => {
  jest.useFakeTimers();
  try {
    const controller = new CardanoHistoryController(
      {
        owner: () => base,
        receipts: async () => [],
        open: () => new Promise(() => undefined),
        limited: () => false,
      },
      undefined,
      100
    );
    const pending = controller.read(base.fullChainId);
    const rejected = expect(pending).rejects.toThrow("revoked");
    await flush();
    controller.invalidate();
    await rejected;
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("pending/unknown first, stable chronology/id, dedup and actual confirmed override", async () => {
  const { mergeHistoryItems } = await import("./history-controller");
  const receipt = { ...item, amount: "1124910", timestamp: 1 };
  const confirmed = {
    ...receipt,
    status: "confirmed" as const,
    amount: "1234567",
    timestamp: 99,
  };
  const pending = { ...item, id: "b".repeat(64), timestamp: 1 };
  const unknown = {
    ...item,
    id: "c".repeat(64),
    status: "unknown" as const,
    timestamp: 1,
  };
  const rejected = {
    ...item,
    id: "d".repeat(64),
    status: "failed" as const,
    timestamp: 100,
  };
  const rows = mergeHistoryItems(
    [confirmed],
    [receipt, pending, unknown, rejected]
  );
  expect(rows.map((r) => r.id)).toEqual([
    unknown.id,
    pending.id,
    rejected.id,
    confirmed.id,
  ]);
  expect(rows.find((r) => r.id === confirmed.id)?.amount).toBe("1234567");
  expect(rows).toHaveLength(4);
});
