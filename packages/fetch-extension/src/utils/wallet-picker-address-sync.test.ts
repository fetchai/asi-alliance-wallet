import { KeyInfo, VaultKeyResponses } from "@keplr-wallet/background";
import {
  beginWalletAddressRows,
  mergeWalletAddressRows,
  walletPickerContextKey,
} from "./wallet-picker-address-sync";
const info = (id: string): KeyInfo => ({
  id,
  name: id,
  type: "mnemonic",
  isSelected: false,
  insensitive: { bip44Path: { account: 1 } },
});
const row = (id: string, address: string) => ({
  status: "fulfilled" as const,
  vaultId: id,
  value: {
    vaultId: id,
    bech32Address: address,
    ethereumHexAddress: `hex-${address}`,
  },
});
test("ID mapping survives reorder/partial failures and never assigns by index", () => {
  const infos = [info("A"), info("B")];
  const result = mergeWalletAddressRows(
    infos,
    {},
    [
      row("B", "B-address"),
      { status: "rejected", vaultId: "A", reason: { message: "fail" } },
    ] as VaultKeyResponses,
    false,
    false
  );
  expect(result["B"]).toMatchObject({ address: "B-address", state: "ready" });
  expect(result["A"]).toMatchObject({ address: "", state: "error" });
});
test("failures retain address visibly stale, use canonical EVM, and ignore malformed/unknown IDs", () => {
  const infos = [info("A"), info("B")],
    previous = { A: { vaultId: "A", address: "old", state: "ready" as const } };
  const result = mergeWalletAddressRows(
    infos,
    previous,
    [
      null,
      row("foreign", "wrong"),
      { status: "rejected", vaultId: "A", reason: {} },
      row("B", "bech"),
    ] as unknown as VaultKeyResponses,
    true,
    false
  );
  expect(result["A"]).toMatchObject({ address: "old", state: "stale" });
  expect(result["B"].address).toBe("hex-bech");
  expect(result["foreign"]).toBeUndefined();
});
test("unsupported state is independent from selection; fingerprint catches same-count/account/name/network changes", () => {
  const a = info("A");
  a.insensitive["cardano"] = { capability: "unsupported" };
  expect(beginWalletAddressRows([a], {}, true)["A"].state).toBe("unsupported");
  const first = walletPickerContextKey("cardano-preview", [a], "unlocked");
  expect(walletPickerContextKey("cardano-preprod", [a], "unlocked")).not.toBe(
    first
  );
  expect(
    walletPickerContextKey("cardano-preview", [info("B")], "unlocked")
  ).not.toBe(first);
  expect(
    walletPickerContextKey(
      "cardano-preview",
      [{ ...a, name: "renamed" }],
      "unlocked"
    )
  ).not.toBe(first);
});
