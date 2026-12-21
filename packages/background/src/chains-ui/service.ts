import { ChainsService } from "../chains";
import {
  autorun,
  computed,
  makeObservable,
  observable,
  runInAction,
} from "mobx";
import { KVStore } from "@keplr-wallet/common";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { ChainIdHelper } from "@keplr-wallet/cosmos";
import { computedFn } from "mobx-utils";
import { VaultService, VaultOperationRevokedAfterCommitError } from "../vault";
import type { CardanoCapability } from "../cardano/vault-adapter";

type ChainUIEnabledChangedHandler = (
  vaultId: string,
  chainIdentifiers: ReadonlyArray<string>
) => void;

export class ChainUIEnabledPublicationAfterCommitError extends Error {
  readonly committed = true;
  constructor(readonly generation: number, readonly cause: unknown) {
    super("Enabled network change committed; publication failed");
  }
}

export class ChainsUIService {
  // @observable.deep을 안쓴 이유가 있는데...
  // value가 빈값이 나올 경우에는 첫번째 chain info를 하나 가진 배열을 반환한다.
  // (무조건 최소한 하나는 enable되어 있어야하기 때문)
  // 하지만 이 경우는 메소드의 반환값이 내부에서 저렇게 처리되었을 뿐이지
  // 실제 저장된 state가 아니기 때문에
  // enable/disable 등에서 state를 처리할때 실수하기가 쉽다.
  // 이 문제를 완하하기 위해서 얇은 맵으로 다룬다.
  // Key: vault id
  @observable.shallow
  protected enabledChainIdentifiersMap = new Map<
    string,
    ReadonlyArray<string>
  >();

  protected onChainUIEnabledChangedHandlers: ChainUIEnabledChangedHandler[] =
    [];

  constructor(
    protected readonly kvStore: KVStore,
    protected readonly chainsService: ChainsService,
    protected readonly vaultService: VaultService,
    // Lazy: the sole KeyRing adapter is constructed after ChainsUI at composition.
    protected readonly cardanoCapability: (
      vaultId: string
    ) => CardanoCapability = () => "unknown"
  ) {
    makeObservable(this);
  }

  async init(): Promise<void> {
    // A projection of the same verified generation as wallet identity; never a second writer.
    autorun(() => {
      const enabled = this.vaultService.persistenceSections.enabledChains;
      runInAction(() => {
        this.enabledChainIdentifiersMap = new Map(Object.entries(enabled));
      });
    });

    this.chainsService.addChainRemovedHandler(this.onChainRemoved);
    this.vaultService.addVaultRemovedHandler(this.onVaultRemoved);
  }

  /** Resolve identifier persistence back to one exact registered full chain ID. */
  private registeredChain(chainId: string, storedIdentifier = false) {
    const identifier = ChainIdHelper.parse(chainId).identifier;
    const matches = this.chainsService
      .getModularChainInfos()
      .filter(
        (chain) => ChainIdHelper.parse(chain.chainId).identifier === identifier
      );
    if (matches.length !== 1) return undefined;
    const registered = this.chainsService.resolveRegisteredChainFamily(
      matches[0].chainId
    );
    if (
      registered?.family === "cardano" &&
      chainId !== (storedIdentifier ? identifier : registered.chainInfo.chainId)
    )
      return undefined;
    return registered;
  }

  private supportsChain(
    vaultId: string,
    chainId: string,
    storedIdentifier = false
  ) {
    if (!this.vaultService.getVault("keyRing", vaultId)) return false;
    const registered = this.registeredChain(chainId, storedIdentifier);
    return (
      !!registered &&
      (registered.family !== "cardano" ||
        this.cardanoCapability(vaultId) === "supported")
    );
  }

  private defaultIdentifiers(vaultId: string): string[] {
    return this.chainsService
      .getChainInfos()
      .filter(
        (chain) => !chain.hideInUI && this.supportsChain(vaultId, chain.chainId)
      )
      .map((chain) => ChainIdHelper.parse(chain.chainId).identifier);
  }

  readonly enabledChainIdentifiersForVault = computedFn(
    (vaultId: string): ReadonlyArray<string> => {
      const persisted = this.enabledChainIdentifiersMap.get(vaultId);
      return persisted === undefined
        ? this.defaultIdentifiers(vaultId)
        : persisted.filter((id) => this.supportsChain(vaultId, id, true));
    },
    { keepAlive: true }
  );

  readonly enabledModularChainInfosForVault = computedFn(
    (vaultId: string): ReadonlyArray<ModularChainInfo> => {
      return this.enabledChainIdentifiersForVault(vaultId).map(
        (chainIdentifier) => {
          return this.chainsService.getModularChainInfoOrThrow(chainIdentifier);
        }
      );
    }
  );

  protected readonly enabledChainIdentifierMapForVault = computedFn(
    (vaultId: string): Map<string, boolean> => {
      const chainIdentifiers = this.enabledChainIdentifiersForVault(vaultId);

      const res = new Map<string, boolean>();
      for (const chainIdentifier of chainIdentifiers) {
        res.set(chainIdentifier, true);
      }
      return res;
    },
    {
      keepAlive: true,
    }
  );

  readonly isEnabled = computedFn(
    (vaultId: string, chainId: string): boolean => {
      if (!this.supportsChain(vaultId, chainId)) return false;
      const chainIdentifier = ChainIdHelper.parse(chainId).identifier;
      return (
        this.enabledChainIdentifierMapForVault(vaultId).get(chainIdentifier) ===
        true
      );
    },
    {
      keepAlive: true,
    }
  );

  private async changeChains(
    vaultId: string,
    chainIds: string[],
    mode: "enable" | "disable" | "toggle"
  ): Promise<void> {
    let completed = false;
    let failed = false;
    let knownCommitted = false;
    try {
      await this.vaultService.updatePersistenceSections((previous) => {
        if (!this.vaultService.getVault("keyRing", vaultId))
          throw new Error("Vault is null");
        // Resolve at the FIFO commit turn so capability/registry refresh cannot go stale.
        const identifiers = Array.from(
          new Set(
            chainIds
              .filter((id) =>
                mode === "disable"
                  ? !!this.registeredChain(id)
                  : this.supportsChain(vaultId, id)
              )
              .map((id) => ChainIdHelper.parse(id).identifier)
          )
        );
        const enabled = new Set(
          previous.enabledChains[vaultId] ?? this.defaultIdentifiers(vaultId)
        );
        for (const id of identifiers) {
          if (mode === "enable" || (mode === "toggle" && !enabled.has(id)))
            enabled.add(id);
          else enabled.delete(id);
        }
        return {
          ...previous,
          enabledChains: {
            ...previous.enabledChains,
            [vaultId]: Array.from(enabled),
          },
        };
      });
      completed = true;
    } catch (error) {
      failed = true;
      knownCommitted = error instanceof VaultOperationRevokedAfterCommitError;
      throw error;
    } finally {
      if (completed || knownCommitted) {
        try {
          for (const handler of this.onChainUIEnabledChangedHandlers)
            handler(vaultId, this.enabledChainIdentifiersForVault(vaultId));
        } catch (error) {
          if (!failed)
            throw new ChainUIEnabledPublicationAfterCommitError(
              this.vaultService.persistenceGeneration,
              error
            );
          // A notification cannot replace the original verified post-commit outcome.
          console.warn("Enabled network notification failed", error);
        }
      }
    }
  }

  toggleChain(vaultId: string, ...chainIds: string[]): Promise<void> {
    return this.changeChains(vaultId, chainIds, "toggle");
  }
  enableChain(vaultId: string, ...chainIds: string[]): Promise<void> {
    return this.changeChains(vaultId, chainIds, "enable");
  }
  disableChain(vaultId: string, ...chainIds: string[]): Promise<void> {
    return this.changeChains(vaultId, chainIds, "disable");
  }

  getVaultsByEnabledChain = computedFn(
    (chainId: string): ReadonlyArray<string> => {
      const vaultIds = this.vaultService
        .getVaults("keyRing")
        .map((vault) => vault.id);
      const vaults = [];
      for (const vaultId of vaultIds) {
        if (this.isEnabled(vaultId, chainId)) {
          vaults.push(vaultId);
        }
      }
      return vaults;
    },
    {
      keepAlive: true,
    }
  );

  @computed
  get allEnabledChainIdentifiers(): ReadonlyArray<string> {
    const set = new Set<string>();
    for (const vault of this.vaultService.getVaults("keyRing")) {
      for (const chainIdentifier of this.enabledChainIdentifiersForVault(
        vault.id
      )) {
        set.add(chainIdentifier);
      }
    }
    return Array.from(set);
  }

  addChainUIEnabledChangedHandler(handler: ChainUIEnabledChangedHandler) {
    this.onChainUIEnabledChangedHandlers.push(handler);
  }

  protected readonly onChainRemoved = (chainInfo: ChainInfo) => {
    const identifier = ChainIdHelper.parse(chainInfo.chainId).identifier;
    // ChainsService's removal callback is synchronous. Keep failure visible and leave the
    // committed map intact; its projection filters networks no longer in the registry.
    this.vaultService
      .updatePersistenceSections((previous) => ({
        ...previous,
        enabledChains: Object.fromEntries(
          Object.entries(previous.enabledChains).map(([id, chains]) => [
            id,
            chains.filter((chain) => chain !== identifier),
          ])
        ),
      }))
      .catch((error) => console.warn("Enabled network cleanup failed", error));
  };

  protected readonly onVaultRemoved = (_type: string, _id: string) => {
    // The removal generation already dropped this entry. The autorun above projects it.
  };
}
