import { CardanoHistoryController } from "./history-controller";
import type { CardanoFinancialOwner } from "./financial-read";
import type { CardanoTxHistoryItem } from "./messages";
const owner: CardanoFinancialOwner = {
  bootId: "boot",
  vaultId: "A",
  accountIndex: 0,
  fullChainId: "cardano-preview",
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  runtimeGeneration: 1,
  configGeneration: 1,
};
const id = "ab".repeat(32);
const pending: CardanoTxHistoryItem = {
  id,
  status: "pending",
  direction: "sent",
  amount: "1",
};
const make = (
  receipts: CardanoTxHistoryItem[],
  read: () => Promise<{ items: CardanoTxHistoryItem[]; mightHaveMore: boolean }>
) =>
  new CardanoHistoryController({
    owner: () => owner,
    receipts: async () => receipts,
    open: async () => ({ read }),
    limited: () => false,
  });
test("captured pending remains pending on transient provider failure", async () => {
  const controller = make([pending], async () => {
    throw Error("offline");
  });
  expect(await controller.tracked(owner.fullChainId, id)).toMatchObject({
    txStatus: "pending",
    state: "provider_unavailable",
  });
});
test("confirmed network result overrides captured pending normalized id", async () => {
  const controller = make([pending], async () => ({
    items: [{ ...pending, status: "confirmed" }],
    mightHaveMore: false,
  }));
  expect(
    await controller.tracked(owner.fullChainId, id.toUpperCase())
  ).toMatchObject({ txStatus: "confirmed", state: "ready_with_data" });
});
test("transient failure without receipt stays pending", async () => {
  const controller = make([], async () => {
    throw Error("offline");
  });
  expect(await controller.tracked(owner.fullChainId, id)).toMatchObject({
    txStatus: "pending",
    state: "provider_unavailable",
  });
});
test("normalized confirmed lookup without pending", async () => {
  const controller = make([], async () => ({
    items: [{ ...pending, status: "confirmed" }],
    mightHaveMore: false,
  }));
  expect(
    await controller.tracked(owner.fullChainId, id.toUpperCase())
  ).toMatchObject({ txStatus: "confirmed", state: "ready_with_data" });
});
test("deep scan five pages cooldown and reentry", async () => {
  const now = jest.spyOn(Date, "now");
  now.mockReturnValue(100000);
  const read = jest.fn(async () => ({ items: [], mightHaveMore: true }));
  const controller = make([], read);
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(6);
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(7);
  now.mockReturnValue(131000);
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(13);
  now.mockRestore();
});

test("confirmed initial/deep result clears negative cooldown and owner keys stay independent", async () => {
  let current = { ...owner },
    confirmed = false;
  const read = jest.fn(async () => ({
    items: confirmed ? [{ ...pending, status: "confirmed" as const }] : [],
    mightHaveMore: true,
  }));
  const controller = new CardanoHistoryController({
    owner: () => current,
    receipts: async () => [],
    open: async () => ({ read }),
    limited: () => false,
  });
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(6);
  confirmed = true;
  expect((await controller.tracked(owner.fullChainId, id)).txStatus).toBe(
    "confirmed"
  );
  confirmed = false;
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(13);
  current = { ...owner, configGeneration: 2 };
  await controller.tracked(owner.fullChainId, id);
  expect(read).toHaveBeenCalledTimes(19);
});
