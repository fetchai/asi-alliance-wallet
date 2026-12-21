import type { KeyInfo, VaultKeyResponses } from "@keplr-wallet/background";
import type { AddressRows } from "../../utils/address-cache-store";
import { mergeWalletAddressRows } from "../../utils/wallet-picker-address-sync";

/** The publication predicate is checked after all asynchronous work, not just before the request. */
export async function runWalletPickerAddressSyncAttempt(input: {
  infos: KeyInfo[];
  previous: AddressRows;
  isEvm: boolean;
  cardano: boolean;
  load: () => Promise<VaultKeyResponses>;
  canCommit: () => boolean;
  publish: (rows: AddressRows) => void;
}): Promise<void> {
  const response = await input.load();
  if (!input.canCommit()) return;
  const rows = mergeWalletAddressRows(
    input.infos,
    input.previous,
    response,
    input.isEvm,
    input.cardano
  );
  if (input.canCommit()) input.publish(rows);
}
