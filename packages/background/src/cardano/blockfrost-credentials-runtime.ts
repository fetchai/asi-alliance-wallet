import {
  BlockfrostConfig,
  CardanoNetwork,
  resolveBlockfrostConfig,
} from "@keplr-wallet/cardano";
import { ChainsService } from "../chains/service";
import { VaultService } from "../vault";
import { BlockfrostCredentialsStore } from "./blockfrost-credentials-store";

export interface BlockfrostConfigurationVersion {
  generation: number;
  session: number;
  chainId: string;
  network: CardanoNetwork;
}
/** One config generation for both credential and endpoint changes in this boot. */
export class BlockfrostCredentialsRuntime {
  private currentGeneration = 0;
  private blocked = false;
  private readonly listeners = new Set<() => void>();
  get generation(): number {
    return this.currentGeneration;
  }
  constructor(
    readonly store: BlockfrostCredentialsStore,
    private readonly chains: ChainsService,
    private readonly vault: VaultService
  ) {}
  subscribeInvalidation(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  invalidate(ambiguous = false): void {
    this.blocked ||= ambiguous;
    ++this.currentGeneration;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        console.warn("Cardano configuration invalidation cleanup failed");
      }
    }
  }
  registeredNetwork(chainId: string, network?: CardanoNetwork): CardanoNetwork {
    const family = this.chains.resolveRegisteredChainFamily(chainId);
    if (
      family?.family !== "cardano" ||
      (network !== undefined && family.network !== network)
    )
      throw new Error("cardano_network_mismatch");
    return family.network;
  }
  endpoint(chainId: string): string | undefined {
    this.registeredNetwork(chainId);
    const current = this.chains.getChainInfoOrThrow(chainId);
    const original = this.chains.getOriginalEndpoint(chainId);
    const effective = current.rest || current.rpc;
    return effective !== (original.rest || original.rpc)
      ? effective
      : undefined;
  }
  captureVersion(
    chainId: string,
    network?: CardanoNetwork
  ): BlockfrostConfigurationVersion {
    if (this.vault.isLocked) throw new Error("cardano_wallet_locked");
    if (this.blocked)
      throw new Error("blockfrost_credentials_recovery_required");
    return {
      generation: this.generation,
      session: this.vault.vaultSessionEpoch,
      chainId,
      network: this.registeredNetwork(chainId, network),
    };
  }
  assertVersion(version: BlockfrostConfigurationVersion): void {
    if (
      this.vault.isLocked ||
      this.blocked ||
      version.session !== this.vault.vaultSessionEpoch ||
      version.generation !== this.generation ||
      this.registeredNetwork(version.chainId) !== version.network
    )
      throw new Error("blockfrost_configuration_revoked");
  }
  resolve(version: BlockfrostConfigurationVersion): BlockfrostConfig | null {
    this.assertVersion(version);
    const resolved = resolveBlockfrostConfig(
      version.network,
      this.store.getPrefs(version.network)
    );
    return resolved
      ? {
          ...resolved,
          baseUrl: this.endpoint(version.chainId) ?? resolved.baseUrl,
        }
      : null;
  }
}
