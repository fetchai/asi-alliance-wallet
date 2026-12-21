import type { Key } from "@keplr-wallet/cardano";
import { getCardanoNetworkFromChainId } from "@keplr-wallet/common";
import {
  CARDANO_KEY_CONTEXT_DEADLINE_MS,
  CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE,
  cardanoKeyDerivationAvailable,
  deriveCardanoKey,
} from "./key-context";
import { PlainObject, Vault, VaultService } from "../vault";

export type CardanoCapability = "supported" | "unsupported" | "unknown";
export type CardanoOfflineKey = Promise<Key> & {
  readonly completion: Promise<Key>;
};

/** Computed only by background from the vault's real secret at creation/unlock. */
export function cardanoMetadata(
  keyRingType: string,
  sensitive: PlainObject
): PlainObject {
  const mnemonic = sensitive["mnemonic"];
  const length =
    keyRingType === "mnemonic" && typeof mnemonic === "string"
      ? mnemonic.trim().split(/\s+/).length
      : undefined;
  return {
    version: 1,
    capability: length === 24 ? "supported" : "unsupported",
    ...(length === undefined ? {} : { mnemonicLength: length }),
  };
}

const copyKey = (key: Key): Key => ({
  ...key,
  address: Uint8Array.from(key.address),
  pubKey: Uint8Array.from(key.pubKey),
});

/** Keys only. Registry authority is injected by the host; no runtime or selection. */
export class CardanoVaultAdapter {
  private readonly cache = new Map<string, { guard: () => void; key: Key }>();
  private readonly flights = new Map<
    string,
    { guard: () => void; flight: CardanoOfflineKey }
  >();

  constructor(
    private readonly vaultService: VaultService,
    private readonly resolveRegisteredChain: (
      chainId: string
    ) => { chainId: string; features?: readonly string[] } | undefined,
    private readonly deadlineMs = CARDANO_KEY_CONTEXT_DEADLINE_MS
  ) {
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0)
      throw new Error("Invalid Cardano key deadline");
  }

  capability(vaultId: string): CardanoCapability {
    // Native runtimes report unsupported regardless of portable metadata.
    if (!cardanoKeyDerivationAvailable) return "unsupported";
    const vault = this.requireVault(vaultId);
    const metadata = vault.insensitive["cardano"];
    if (metadata && typeof metadata === "object" && metadata["version"] === 1) {
      const capability = metadata["capability"];
      if (capability === "supported" || capability === "unsupported")
        return capability;
    }
    return vault.insensitive["keyRingType"] === "mnemonic"
      ? "unknown"
      : "unsupported";
  }

  async refreshCapabilities(): Promise<void> {
    const guard = this.vaultService.captureOperationGuard();
    for (const vault of this.vaultService.getVaults("keyRing")) {
      guard();
      const metadata = cardanoMetadata(
        String(vault.insensitive["keyRingType"]),
        this.vaultService.decrypt(vault.sensitive)
      );
      if (
        JSON.stringify(vault.insensitive["cardano"]) !==
        JSON.stringify(metadata)
      )
        await this.vaultService.patchInsensitiveToVault(
          "keyRing",
          vault.id,
          (latest) => ({ ...latest, cardano: metadata })
        );
    }
    guard();
  }

  private requireVault(id: string): Vault {
    const vault = this.vaultService.getVault("keyRing", id);
    if (!vault) throw new Error("Cardano vault does not exist");
    return vault;
  }

  private validateChain(chainId: string): void {
    getCardanoNetworkFromChainId(chainId);
    const chain = this.resolveRegisteredChain(chainId);
    if (chain?.chainId !== chainId || !chain.features?.includes("cardano"))
      throw new Error("network_context_unregistered_cardano_chain");
  }

  private name(vault: Vault, chainId: string): string {
    const meta = vault.insensitive["keyRingMeta"];
    const encoded =
      meta && typeof meta === "object" ? meta["nameByChain"] : undefined;
    if (typeof encoded === "string") {
      try {
        const names = JSON.parse(encoded);
        if (names && typeof names[chainId] === "string" && names[chainId])
          return names[chainId];
      } catch (_) {
        // Upstream accepts serialized per-chain names; malformed optional names fall back.
      }
    }
    return String(vault.insensitive["keyRingName"] || "Unnamed Account");
  }

  private prune(): void {
    for (const entries of [this.cache, this.flights]) {
      for (const [id, entry] of entries) {
        try {
          entry.guard();
        } catch (_) {
          entries.delete(id);
        }
      }
    }
  }

  /** Same bounded promise until SDK completion, even after the caller deadline. */
  getKey(chainId: string, vaultId: string): CardanoOfflineKey {
    this.validateChain(chainId);
    // Reaches this only after SDK derivation is available, so native rejects
    // before vault decryption or derivation.
    if (!cardanoKeyDerivationAvailable)
      throw new Error(CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE);
    const sessionGuard = this.vaultService.captureOperationGuard();
    const vault = this.requireVault(vaultId);
    if (vault.insensitive["keyRingType"] !== "mnemonic")
      throw new Error("Cardano wallet capability unsupported");
    const path = vault.insensitive["bip44Path"];
    const account =
      path && typeof path === "object" ? path["account"] : undefined;
    if (
      typeof account !== "number" ||
      !Number.isInteger(account) ||
      account < 0 ||
      account >= 0x80000000
    )
      throw new Error("Invalid Cardano account");
    const cipher = Buffer.from(vault.sensitive).toString("hex");
    const capability = JSON.stringify(vault.insensitive["cardano"]);
    const guard = () => {
      sessionGuard();
      this.validateChain(chainId);
      const current = this.requireVault(vaultId);
      const currentPath = current.insensitive["bip44Path"];
      if (
        Buffer.from(current.sensitive).toString("hex") !== cipher ||
        !currentPath ||
        typeof currentPath !== "object" ||
        currentPath["account"] !== account ||
        JSON.stringify(current.insensitive["cardano"]) !== capability ||
        current.insensitive["keyRingType"] !== "mnemonic"
      )
        throw new Error("Cardano key context revoked");
    };
    this.prune();
    const id = JSON.stringify([vaultId, chainId, account, 1, cipher]);
    const cached = this.cache.get(id);
    if (cached) {
      const result = Promise.resolve().then(() => {
        cached.guard();
        return copyKey(cached.key);
      });
      return Object.assign(result, { completion: result });
    }
    const existing = this.flights.get(id);
    if (existing) return existing.flight;
    const sensitive = this.vaultService.decrypt(vault.sensitive);
    const metadata = cardanoMetadata("mnemonic", sensitive);
    if (metadata["capability"] !== "supported")
      throw new Error("Cardano requires 24-word mnemonic");
    // Extension password and secp masterSeedText never enter CIP1852 derivation.
    const derivation = deriveCardanoKey(
      {
        mnemonicWords: (sensitive["mnemonic"] as string).trim().split(/\s+/),
        chainId,
        accountIndex: account,
      },
      this.deadlineMs
    );
    const completion = derivation.completion.then((key) => {
      guard();
      this.cache.set(id, { guard, key: copyKey(key) });
      return key;
    });
    const result = derivation.result.then((key) => {
      guard();
      return copyKey(key);
    });
    const flight = Object.assign(result, { completion });
    this.flights.set(id, { guard, flight });
    const release = () => {
      if (this.flights.get(id)?.flight === flight) this.flights.delete(id);
    };
    completion.then(release, release);
    return flight;
  }

  /** Internal bulk lookup; permission and authoritative selection belong to host. */
  async getKeys(
    chainId: string
  ): Promise<(Key & { id: string; name: string })[]> {
    this.validateChain(chainId);
    const guard = this.vaultService.captureOperationGuard();
    const vaults = [...this.vaultService.getVaults("keyRing")];
    const identities = vaults.map((vault) => ({
      id: vault.id,
      cipher: Buffer.from(vault.sensitive).toString("hex"),
      account: JSON.stringify(vault.insensitive["bip44Path"]),
      capability: JSON.stringify(vault.insensitive["cardano"]),
      type: vault.insensitive["keyRingType"],
    }));
    const bulkGuard = () => {
      guard();
      this.validateChain(chainId);
      for (const identity of identities) {
        const current = this.requireVault(identity.id);
        if (
          Buffer.from(current.sensitive).toString("hex") !== identity.cipher ||
          JSON.stringify(current.insensitive["bip44Path"]) !==
            identity.account ||
          JSON.stringify(current.insensitive["cardano"]) !==
            identity.capability ||
          current.insensitive["keyRingType"] !== identity.type
        )
          throw new Error("Cardano bulk key context revoked");
      }
    };
    const keys = await Promise.all(
      vaults.map(async (vault) => {
        let key: Key;
        try {
          key = await this.getKey(chainId, vault.id);
        } catch (_) {
          key = {
            algo: "cardano_derivation_failed",
            pubKey: new Uint8Array(),
            address: new Uint8Array(),
            isNanoLedger: false,
            isKeystone: false,
          };
        }
        bulkGuard();
        return {
          ...key,
          id: vault.id,
          name: this.name(this.requireVault(vault.id), chainId),
        };
      })
    );
    bulkGuard();
    return keys.map((key) => ({
      ...key,
      name: this.name(this.requireVault(key.id), chainId),
    }));
  }
}
