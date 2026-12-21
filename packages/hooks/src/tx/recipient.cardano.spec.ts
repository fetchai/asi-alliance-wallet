import { Bech32Address } from "@keplr-wallet/cosmos";
import { validateCardanoRecipient } from "./recipient";
const address = (network: number, kind = 6, length = 29) => {
  const bytes = new Uint8Array(length);
  bytes[0] = (kind << 4) | network;
  return new Bech32Address(bytes).toBech32(
    network ? "addr" : "addr_test",
    1023
  );
};
test("checks checksum, payment header and network without affecting Cosmos", () => {
  expect(() =>
    validateCardanoRecipient(address(0), "cardano-preview")
  ).not.toThrow();
  expect(() =>
    validateCardanoRecipient(address(1), "cardano-mainnet")
  ).not.toThrow();
  expect(() =>
    validateCardanoRecipient(address(1), "cardano-preprod")
  ).toThrow();
  expect(() =>
    validateCardanoRecipient(address(0, 14), "cardano-preview")
  ).toThrow();
  expect(() =>
    validateCardanoRecipient(address(0).slice(0, -1) + "z", "cardano-preview")
  ).toThrow();
  expect(() =>
    validateCardanoRecipient("cosmos1bad", "cardano-preview")
  ).toThrow();
});
