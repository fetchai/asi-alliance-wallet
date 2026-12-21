import { resolveWalletPickerItemState } from "./resolve-wallet-picker-item-state";
test.each(["error", "stale", "loading", "unsupported"] as const)(
  "%s state never makes an unavailable address actionable",
  (state) => {
    expect(
      resolveWalletPickerItemState({ vaultId: "A", address: "retained", state })
        .clickable
    ).toBe(false);
  }
);
test("only a fresh ready wallet-bound address is clickable", () => {
  expect(
    resolveWalletPickerItemState({
      vaultId: "A",
      address: "fresh",
      state: "ready",
    })
  ).toMatchObject({ text: "fresh", clickable: true, loading: false });
  expect(
    resolveWalletPickerItemState({
      vaultId: "A",
      address: "old",
      state: "stale",
    }).text
  ).toContain("refresh failed");
});
