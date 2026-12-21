import { CardanoQueriesStore } from "./queries";
const context = {
  vaultId: "A",
  chainId: "cardano-preview",
  accountIndex: 0,
  address: "addr_test",
  revision: "1",
};
const dto = {
  owner: {
    bootId: "b",
    vaultId: "A",
    fullChainId: "cardano-preview",
    accountIndex: 0,
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    runtimeGeneration: 1,
    configGeneration: 1,
  },
  address: "addr_test",
  available: "9007199254740993",
  total: "9007199254740993",
  assets: [
    {
      assetId: "ff".repeat(28) + "4142",
      quantity: "9007199254740993",
      name: "Registry name",
      ticker: "TICK",
      decimals: 2,
      isNft: true,
    },
  ],
  metadataState: "available" as const,
};
test("dedicated native registries share one current snapshot and preserve exact quantities/metadata", async () => {
  const read = jest.fn(async () => dto),
    store = new CardanoQueriesStore(read);
  store.setContext(context);
  await Promise.resolve();
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(1);
  expect(
    store.balanceRegistry.getBalance("cardano-preview", "addr_test")
  ).toMatchObject({ known: true, quantity: "9007199254740993" });
  expect(
    store.balanceRegistry.getBalance("cardano-preprod", "addr_test").known
  ).toBe(false);
  expect(store.tokenBalanceRegistry.balances[0]).toMatchObject({
    quantity: "9007199254740993",
    currency: { coinDenom: "TICK", coinDecimals: 2, isNft: true },
  });
  expect(
    store.tokenBalanceRegistry.balances[0].currency.coinMinimalDenom
  ).toContain("cardanonative:");
  store.dispose();
  expect(store.tokenBalanceRegistry.balances).toEqual([]);
  expect(
    store.balanceRegistry.getBalance("cardano-preview", "addr_test").quantity
  ).toBeUndefined();
});
test("unavailable balance never becomes known zero and registries cannot fetch another owner", async () => {
  const store = new CardanoQueriesStore(async () => {
    throw Error("offline");
  });
  store.setContext(context);
  await Promise.resolve();
  await Promise.resolve();
  expect(
    store.balanceRegistry.getBalance("cardano-preview", "addr_test")
  ).toMatchObject({ known: false, quantity: undefined });
  expect(store.tokenBalanceRegistry.balances).toEqual([]);
});
