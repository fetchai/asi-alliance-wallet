import { runWalletPickerAddressSyncAttempt } from "./run-wallet-picker-address-sync";
import { KeyInfo, VaultKeyResponses } from "@keplr-wallet/background";
const infos: KeyInfo[] = [
  { id: "A", name: "A", type: "mnemonic", isSelected: true, insensitive: {} },
];
test("stale async completion is a full publication no-op", async () => {
  let current = true,
    release!: (rows: VaultKeyResponses) => void;
  const publish = jest.fn();
  const pending = runWalletPickerAddressSyncAttempt({
    infos,
    previous: {},
    isEvm: false,
    cardano: true,
    canCommit: () => current,
    publish,
    load: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  current = false;
  release([]);
  await pending;
  expect(publish).not.toHaveBeenCalled();
});
test("missing row settles to error instead of infinite loading", async () => {
  const publish = jest.fn();
  await runWalletPickerAddressSyncAttempt({
    infos,
    previous: {},
    isEvm: false,
    cardano: true,
    canCommit: () => true,
    publish,
    load: async () => [],
  });
  expect(publish).toHaveBeenCalledWith({
    A: { vaultId: "A", address: "", state: "error" },
  });
});
