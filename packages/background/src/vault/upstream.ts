import { KVStore } from "@keplr-wallet/common";
import { VaultTransitionSections } from "./service";

/** Read-only bootstrap. The full keyring migration and mapping run in the keyring layer. */
export async function readUpstreamSections(
  keyring: KVStore,
  chains: KVStore,
  released: KVStore,
  vault?: KVStore
): Promise<VaultTransitionSections> {
  if (!keyring.listKeys || keyring.persistenceCleanupAvailable?.() === false)
    throw new Error("Upstream key enumeration unavailable");
  const markerKeys = (await keyring.listKeys()).filter(
    (key) =>
      key === "migration/v1" ||
      key.startsWith("migration/v1/keyStore/") ||
      key === "__migrate_skip_coin_type"
  );
  const [
    selectedVaultId,
    enabledChains,
    markers,
    legacySelected,
    legacyWallets,
  ] = await Promise.all([
    keyring.get<string | null>("selectedVaultId"),
    chains.get<VaultTransitionSections["enabledChains"] | null>(
      "enabledChainIdentifiesMap"
    ),
    Promise.all(markerKeys.map((key) => keyring.get(key))),
    // Read both legacy keyring slots ("key-store", "key-multi-store") before
    // any new vault write is enabled.
    released.get("key-store"),
    released.get("key-multi-store"),
  ]);
  const upstreamVaults = vault
    ? (await vault.get<Record<string, unknown[]>>("vaultMap")) ?? {}
    : undefined;
  if (legacyWallets != null && !Array.isArray(legacyWallets))
    throw new Error(
      "Unrecognized upstream legacy collection; preserved for recovery"
    );
  if (
    legacySelected != null &&
    (!Array.isArray(legacyWallets) || legacyWallets.length === 0)
  )
    throw new Error("Torn upstream legacy selection; preserved for recovery");
  if (
    (upstreamVaults === undefined ||
      (upstreamVaults["keyRing"] ?? []).length > 0) &&
    markers.some(
      (marker) => marker !== undefined && marker !== null && marker !== false
    )
  )
    throw new Error(
      "Unverifiable upstream migration markers; preserved for migration recovery"
    );
  return {
    selectedVaultId: selectedVaultId ?? null,
    enabledChains: enabledChains ?? {},
    migration: { version: 1, complete: false, mapping: {} },
  };
}
