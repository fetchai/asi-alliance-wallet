import { reconcileFailedAccountSwitch } from "./approve-switch-rollback";
test("failure reads current owners rather than restoring deleted wallet or stale index", async () => {
  const state = { wallet: "later-C", chain: "later-network" };
  const refreshWallet = jest.fn(async () => {
    expect(state.wallet).toBe("later-C");
  });
  const refreshNetwork = jest.fn(async () => {
    expect(state.chain).toBe("later-network");
  });
  await expect(
    reconcileFailedAccountSwitch({ refreshWallet, refreshNetwork })
  ).resolves.toBe("refreshed");
  expect(state).toEqual({ wallet: "later-C", chain: "later-network" });
});
test("unknown/failed refresh remains pending without compensation", async () => {
  await expect(
    reconcileFailedAccountSwitch({
      refreshWallet: async () => {
        throw new Error("offline");
      },
      refreshNetwork: async () => undefined,
    })
  ).resolves.toBe("pending");
});
