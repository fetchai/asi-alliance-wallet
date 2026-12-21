import type { KeyInfo, VaultKeyResponses } from "@keplr-wallet/background";
import type { AddressRows } from "./address-cache-store";

/** Full public projection context. No index-based account/address association. */
export function walletPickerContextKey(
  chainId: string,
  infos: KeyInfo[],
  status: string
): string {
  return JSON.stringify([chainId, status, infos]);
}
export function walletSupportsCardano(info: KeyInfo): boolean {
  const metadata = info.insensitive["cardano"];
  return (
    info.type === "mnemonic" &&
    (!metadata ||
      typeof metadata !== "object" ||
      metadata["capability"] !== "unsupported")
  );
}
export function beginWalletAddressRows(
  infos: KeyInfo[],
  previous: AddressRows,
  cardano: boolean
): AddressRows {
  return Object.fromEntries(
    infos.map((info) => [
      info.id,
      {
        vaultId: info.id,
        address: previous[info.id]?.address ?? "",
        state:
          cardano && !walletSupportsCardano(info)
            ? "unsupported"
            : previous[info.id]?.address
            ? "stale"
            : "loading",
      },
    ])
  );
}
export function mergeWalletAddressRows(
  infos: KeyInfo[],
  previous: AddressRows,
  response: VaultKeyResponses,
  isEvm: boolean,
  cardano: boolean
): AddressRows {
  const result = beginWalletAddressRows(infos, previous, cardano);
  const ids = new Set(infos.map((info) => info.id));
  const seen = new Set<string>();
  if (!Array.isArray(response))
    throw new Error("Invalid public address response");
  for (const row of response) {
    if (
      !row ||
      typeof row.vaultId !== "string" ||
      !ids.has(row.vaultId) ||
      seen.has(row.vaultId)
    )
      continue;
    seen.add(row.vaultId);
    if (result[row.vaultId].state === "unsupported") continue;
    const address =
      row.status === "fulfilled" && row.value?.vaultId === row.vaultId
        ? isEvm
          ? row.value.ethereumHexAddress
          : row.value.bech32Address
        : undefined;
    if (typeof address === "string" && address.trim()) {
      result[row.vaultId] = {
        vaultId: row.vaultId,
        address: address.trim(),
        state: "ready",
      };
    } else {
      const retained = row.cached
        ? isEvm
          ? row.cached.ethereumHexAddress
          : row.cached.bech32Address
        : previous[row.vaultId]?.address;
      result[row.vaultId] = {
        vaultId: row.vaultId,
        address: typeof retained === "string" ? retained : "",
        state: retained ? "stale" : "error",
      };
    }
  }
  for (const id of ids)
    if (!seen.has(id) && result[id].state !== "unsupported") {
      result[id] = {
        ...result[id],
        state: result[id].address ? "stale" : "error",
      };
    }
  return result;
}
