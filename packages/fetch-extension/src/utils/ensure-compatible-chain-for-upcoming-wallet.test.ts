import { ensureCompatibleChainForUpcomingWallet } from "./ensure-compatible-chain-for-upcoming-wallet";
test("awaits authoritative wallet/fallback commit before reading network projection", async () => {
  let resolve!: () => void;
  const selected = new Promise<void>((yes) => {
    resolve = yes;
  });
  const refreshNetwork = jest.fn(async () => "applied" as const);
  const result = ensureCompatibleChainForUpcomingWallet({
    selectWallet: () => selected,
    refreshWallet: async () => undefined,
    refreshNetwork,
  });
  expect(refreshNetwork).not.toHaveBeenCalled();
  resolve();
  await expect(result).resolves.toBe("applied");
});
test("unconfirmed selection reconciles current owners without frontend rollback; committed projection retry remains retry", async () => {
  const refreshNetwork = jest.fn(async () => "retry-scheduled" as const);
  await expect(
    ensureCompatibleChainForUpcomingWallet({
      refreshWallet: async () => undefined,
      selectWallet: async () => {
        throw new Error("revoked");
      },
      refreshNetwork,
    })
  ).rejects.toThrow("revoked");
  expect(refreshNetwork).toHaveBeenCalledTimes(1);
  await expect(
    ensureCompatibleChainForUpcomingWallet({
      selectWallet: async () => undefined,
      refreshWallet: async () => undefined,
      refreshNetwork,
    })
  ).resolves.toBe("retry-scheduled");
});
