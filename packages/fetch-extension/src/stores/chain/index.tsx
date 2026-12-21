import {
  observable,
  action,
  computed,
  makeObservable,
  flow,
  flowResult,
  autorun,
  runInAction,
  toJS,
} from "mobx";

import {
  IChainInfoImpl,
  ChainStore as BaseChainStore,
  DeferInitialQueryController,
  ObservableQuery,
} from "@keplr-wallet/stores";

import { ChainInfo, ModularChainInfo, AppCurrency } from "@keplr-wallet/types";
import {
  ChainInfoWithCoreTypes,
  GetNetworkProjectionMsg,
  NetworkProjection,
  RemoveSuggestedChainInfoMsg,
  SetChainEndpointsMsg,
  ClearChainEndpointsMsg,
  SuggestChainInfoMsg,
  SetSelectedChainMsg,
  SelectSelectedChainMsg,
  NetworkAuthoritySnapshot,
  TryUpdateAllChainInfosMsg,
  GetEnabledChainIdentifiersMsg,
  GetTokenScansMsg,
  RevalidateTokenScansMsg,
  TokenScan,
  TokenScanInfo,
  ToggleChainsMsg,
  EnableChainsMsg,
  DismissNewTokenFoundInMainMsg,
  TryUpdateEnabledChainInfosMsg,
  EnableVaultsWithCosmosAddressMsg,
  ClearAllSuggestedChainInfosMsg,
  ClearAllChainEndpointsMsg,
  DisableChainsMsg,
} from "@keplr-wallet/background";
import { BACKGROUND_PORT } from "@keplr-wallet/router";
import { MessageRequester } from "@keplr-wallet/router";
import {
  KVStore,
  toGenerator,
  createNetworkProjectionController,
  createProjectionHydrationGate,
  applyNetworkProjectionBundle,
  applySelectedChainAuthority,
  createEndpointsQueryRefreshLatch,
  armEndpointsQueryRefresh,
  noteEndpointsMutationSyncOutcome,
  shouldRefreshQueriesOnAcceptedApply,
  NetworkProjectionController,
  ProjectionSyncOutcome,
  ProjectionHydrationGate,
  EndpointsQueryRefreshLatch,
} from "@keplr-wallet/common";
import { selectChainAndPersistWiring } from "./select-chain-and-persist-wiring";
import { ChainIdHelper } from "@keplr-wallet/cosmos";
// eslint-disable-next-line import/no-extraneous-dependencies
import { KeyRingStore } from "@keplr-wallet/stores-core";

export type RequiredCurrencyTokenScan = Omit<
  TokenScan,
  "infos" | "dismissedInfos"
> & {
  infos: (Omit<TokenScanInfo, "assets"> & {
    assets: (TokenScan["infos"][number]["assets"][number] & {
      currency: AppCurrency;
    })[];
  })[];
  dismissedInfos?: (Omit<TokenScanInfo, "assets"> & {
    assets: (TokenScan["infos"][number]["assets"][number] & {
      currency: AppCurrency;
    })[];
  })[];
};

export class ChainStore extends BaseChainStore<ChainInfoWithCoreTypes> {
  @observable.ref
  protected _enabledChainIdentifiers: string[] = [];

  @observable.ref
  protected _tokenScans: TokenScan[] = [];
  @observable.ref
  protected _tokenScansWithoutDismissed: TokenScan[] = [];

  @observable
  protected _lastTokenScanRevalidateTimestamp: Map<string, number> = new Map();

  @observable
  protected _selectedChainId: string;

  @observable
  protected _lastSyncedEnabledChainsVaultId: string = "";

  @observable
  protected _isInitializing: boolean = false;

  @observable
  protected chainInfoInUIConfig: {
    disabledChains: string[];
  };

  @observable
  protected _showTestnet: boolean = false;

  @observable
  protected _acceptedRevision = 0;
  @observable
  protected _acceptedConfigGeneration = 0;
  @observable
  protected _projectionReady = false;
  protected readonly projectionController: NetworkProjectionController;
  // Each write owns its completion and retry state. Another mutation may still
  // be awaiting delivery when an earlier mutation's projection finishes.
  protected readonly endpointsQueryRefreshLatches =
    new Set<EndpointsQueryRefreshLatch>();
  protected readonly projectionHydrationGate: ProjectionHydrationGate;
  protected readonly initialization: Promise<void>;

  constructor(
    protected readonly kvStore: KVStore,
    protected readonly embedChainInfos: (ModularChainInfo | ChainInfo)[],
    protected readonly requester: MessageRequester,
    protected readonly keyRingStore: Pick<
      KeyRingStore,
      "selectedKeyInfo" | "status" | "waitUntilInitialized"
    >,
    protected readonly updateAllChainInfo: boolean,
    protected readonly deferInitialQueryController: DeferInitialQueryController
  ) {
    super(
      embedChainInfos.map((chainInfo) => {
        return {
          ...chainInfo,
          ...{
            embeded: true,
          },
        };
      })
    );

    this._selectedChainId = embedChainInfos[0].chainId;

    this.chainInfoInUIConfig = {
      disabledChains: [],
    };

    // Should be enabled at least one chain.
    this._enabledChainIdentifiers = [
      ChainIdHelper.parse(embedChainInfos[0].chainId).identifier,
    ];

    this.projectionController =
      createNetworkProjectionController<NetworkProjection>({
        pullBundle: () =>
          this.requester.sendMessage(
            BACKGROUND_PORT,
            new GetNetworkProjectionMsg()
          ),
        applyBundle: (bundle) => this.applyProjectionBundle(bundle),
      });
    this.projectionHydrationGate = createProjectionHydrationGate({
      releaseInitialQueries: () => this.deferInitialQueryController.ready(),
      setInitializing: (value) =>
        runInAction(() => {
          this._isInitializing = value;
        }),
    });
    makeObservable(this);
    this.initialization = flowResult(this.init());
    // Legacy construction is fire-and-forget. Required callers await the same
    // bounded initialization promise through waitUntilInitialized().
    void this.initialization.catch(() => undefined);
  }

  get isInitializing(): boolean {
    return this._isInitializing;
  }

  async waitUntilInitialized(): Promise<void> {
    await this.initialization;
    this.assertNetworkProjectionReady();
  }

  get acceptedRevision(): number {
    return this._acceptedRevision;
  }
  get projectionReady(): boolean {
    return this._projectionReady;
  }

  assertNetworkProjectionReady(): void {
    if (!this._projectionReady) {
      throw new Error("network_projection_not_ready");
    }
  }

  invalidateNetworkProjection(): void {
    this.projectionController.invalidate();
  }
  syncNetworkProjection(): Promise<ProjectionSyncOutcome> {
    return this.projectionController.syncNow();
  }
  cancelPendingNetworkProjectionRetry(): void {
    this.projectionController.cancelPendingRetry();
  }
  dispose(): void {
    this.projectionController.dispose();
  }

  protected applyProjectionBundle(
    bundle: NetworkProjection
  ): "accepted" | "rejected" {
    if (this.projectionController.disposed) return "rejected";
    const result = runInAction(() =>
      applyNetworkProjectionBundle(
        {
          getLocalConfigGeneration: () => this._acceptedConfigGeneration,
          setLocalConfigGeneration: (generation) => {
            this._acceptedConfigGeneration = generation;
          },
          getLocalSnapshot: () => ({
            chainId: this._selectedChainId,
            revision: this._acceptedRevision,
          }),
          setLocalSnapshot: (snapshot) => {
            this._selectedChainId = snapshot.chainId;
            this._acceptedRevision = snapshot.revision;
          },
          // Validate selection against every modular family, then apply both registries
          // in the same MobX action. No Cosmos-only registry conversion.
          setChainInfos: () =>
            this.setEmbeddedChainInfosV2({
              chainInfos: bundle.chainInfos,
              modulrChainInfos: bundle.modularChainInfos,
            }),
        },
        {
          selection: bundle.selection,
          configGeneration: bundle.configGeneration,
          chainInfos: [...bundle.chainInfos, ...bundle.modularChainInfos],
        }
      )
    );
    if (result === "stale" || result === "protocol-violation")
      return "rejected";
    runInAction(() => {
      this._projectionReady = true;
    });
    this.projectionHydrationGate.onPullSucceeded();
    let refreshQueries = false;
    for (const latch of this.endpointsQueryRefreshLatches) {
      if (shouldRefreshQueriesOnAcceptedApply(latch)) refreshQueries = true;
      if (!latch.pending) this.endpointsQueryRefreshLatches.delete(latch);
    }
    if (refreshQueries) {
      ObservableQuery.refreshAllObserved();
    }
    return "accepted";
  }

  @computed
  get tokenScans(): RequiredCurrencyTokenScan[] {
    let res = this._tokenScans.filter((scan) => {
      if (!this.hasChain(scan.chainId) && !this.hasModularChain(scan.chainId)) {
        return false;
      }

      const chainIdentifier = ChainIdHelper.parse(scan.chainId).identifier;
      return !this.enabledChainIdentifiesMap.get(chainIdentifier);
    });

    res = res
      .map((scan) => {
        return {
          ...scan,
          infos: scan.infos
            .map((info) => {
              return {
                ...info,
                assets: info.assets
                  .map((asset) => {
                    if (asset.currency) {
                      return asset;
                    }

                    if (asset.coinMinimalDenom) {
                      if (this.hasChain(scan.chainId)) {
                        const currency = this.getChain(
                          scan.chainId
                        ).findCurrency(asset.coinMinimalDenom);
                        if (currency) {
                          return {
                            ...asset,
                            currency,
                          };
                        }
                      }
                    }

                    return asset;
                  })
                  .filter((asset) => {
                    return !!asset.currency;
                  }),
              };
            })
            .filter((info) => {
              return info.assets.length > 0;
            }),
        };
      })
      .filter((scan) => {
        return scan.infos.length > 0;
      });

    return res as RequiredCurrencyTokenScan[];
  }

  @computed
  get tokenScansWithoutDismissed(): RequiredCurrencyTokenScan[] {
    let res = this._tokenScansWithoutDismissed.filter((scan) => {
      if (!this.hasChain(scan.chainId) && !this.hasModularChain(scan.chainId)) {
        return false;
      }

      const chainIdentifier = ChainIdHelper.parse(scan.chainId).identifier;
      return !this.enabledChainIdentifiesMap.get(chainIdentifier);
    });

    res = res
      .map((scan) => {
        return {
          ...scan,
          infos: scan.infos
            .map((info) => {
              return {
                ...info,
                assets: info.assets
                  .map((asset) => {
                    if (asset.currency) {
                      return asset;
                    }

                    if (asset.coinMinimalDenom) {
                      if (this.hasChain(scan.chainId)) {
                        const currency = this.getChain(
                          scan.chainId
                        ).findCurrency(asset.coinMinimalDenom);
                        if (currency) {
                          return {
                            ...asset,
                            currency,
                          };
                        }
                      }
                    }

                    return asset;
                  })
                  .filter((asset) => {
                    return !!asset.currency;
                  }),
              };
            })
            .filter((info) => {
              return info.assets.length > 0;
            }),
        };
      })
      .filter((scan) => {
        return scan.infos.length > 0;
      });

    return res as RequiredCurrencyTokenScan[];
  }

  @computed
  override get chainInfos(): IChainInfoImpl<ChainInfoWithCoreTypes>[] {
    // Sort by chain name.
    // The first chain has priority to be the first.
    return super.chainInfos.sort((a, b) => {
      const aChainIdentifier = ChainIdHelper.parse(a.chainId).identifier;
      const bChainIdentifier = ChainIdHelper.parse(b.chainId).identifier;

      if (
        aChainIdentifier ===
        ChainIdHelper.parse(this.embedChainInfos[0].chainId).identifier
      ) {
        return -1;
      }
      if (
        bChainIdentifier ===
        ChainIdHelper.parse(this.embedChainInfos[0].chainId).identifier
      ) {
        return 1;
      }

      return a.chainName.trim().localeCompare(b.chainName.trim());
    });
  }

  @computed
  override get modularChainInfos(): ModularChainInfo[] {
    // Sort by chain name.
    // The first chain has priority to be the first.
    return super.modularChainInfos.sort((a, b) => {
      const aChainIdentifier = ChainIdHelper.parse(a.chainId).identifier;
      const bChainIdentifier = ChainIdHelper.parse(b.chainId).identifier;

      if (
        aChainIdentifier ===
        ChainIdHelper.parse(this.embedChainInfos[0].chainId).identifier
      ) {
        return -1;
      }
      if (
        bChainIdentifier ===
        ChainIdHelper.parse(this.embedChainInfos[0].chainId).identifier
      ) {
        return 1;
      }

      return a.chainName.trim().localeCompare(b.chainName.trim());
    });
  }

  /**
   * Group modular chain infos by linked chain ids.
   * For example, bitcoin has separated chain for native segwit and taproot,
   * but they have to be shown as a same chain in some cases.
   *
   * @returns Grouped modular chain infos.
   */
  @computed
  get groupedModularChainInfos(): (ModularChainInfo & {
    linkedModularChainInfos?: ModularChainInfo[];
  })[] {
    const linkedChainInfosByChainKey = new Map<string, ModularChainInfo[]>();
    const groupedModularChainInfos: (ModularChainInfo & {
      linkedModularChainInfos?: ModularChainInfo[];
    })[] = [];

    for (const modularChainInfo of this.modularChainInfos) {
      if ("linkedChainKey" in modularChainInfo) {
        const linkedChainKey = modularChainInfo.linkedChainKey;
        const linkedChainInfos = linkedChainInfosByChainKey.get(linkedChainKey);
        if (linkedChainInfos) {
          linkedChainInfos.push(modularChainInfo);
        } else {
          linkedChainInfosByChainKey.set(linkedChainKey, [modularChainInfo]);
        }
      } else {
        groupedModularChainInfos.push(modularChainInfo);
      }
    }

    for (const linkedChainInfos of linkedChainInfosByChainKey.values()) {
      // 하나의 체인 키에 여러개의 체인이 연결되어 있으면 하나의 체인만 남기고 나머지는 버린다
      // CHECK: 어떤 것이 primary 체인인지 결정할 필요가 있는지? 우선 첫번째 체인을 primary로 설정
      if (linkedChainInfos.length > 1) {
        groupedModularChainInfos.push({
          ...linkedChainInfos[0],
          linkedModularChainInfos: linkedChainInfos.slice(1),
        });
      }
    }

    return groupedModularChainInfos;
  }

  @computed
  protected get enabledChainIdentifiesMap(): Map<string, true> {
    if (this._enabledChainIdentifiers.length === 0) {
      // Should be enabled at least one chain.
      const map = new Map<string, true>();
      map.set(
        ChainIdHelper.parse(this.embedChainInfos[0].chainId).identifier,
        true
      );

      return map;
    }

    const map = new Map<string, true>();
    for (const chainIdentifier of this._enabledChainIdentifiers) {
      map.set(chainIdentifier, true);
    }
    return map;
  }

  get enabledChainIdentifiers(): string[] {
    return this._enabledChainIdentifiers;
  }

  @computed
  get modularChainInfosInUI() {
    return this.modularChainInfos.filter((modularChainInfo) => {
      if ("cosmos" in modularChainInfo && modularChainInfo.cosmos.hideInUI) {
        return false;
      }
      const chainIdentifier = ChainIdHelper.parse(
        modularChainInfo.chainId
      ).identifier;

      return this.enabledChainIdentifiesMap.get(chainIdentifier);
    });
  }

  @computed
  get groupedModularChainInfosInUI() {
    return this.groupedModularChainInfos.filter((modularChainInfo) => {
      if ("cosmos" in modularChainInfo && modularChainInfo.cosmos.hideInUI) {
        return false;
      }

      const chainIdentifier = ChainIdHelper.parse(
        modularChainInfo.chainId
      ).identifier;

      return this.enabledChainIdentifiesMap.get(chainIdentifier);
    });
  }

  // chain info들을 list로 보여줄때 hideInUI인 얘들은 빼고 보여줘야한다
  // property 이름이 얘매해서 일단 이렇게 지었다.
  @computed
  get chainInfosInListUI() {
    return this.chainInfos.filter((chainInfo) => {
      return !chainInfo.hideInUI;
    });
  }

  @computed
  get modularChainInfosInListUI() {
    return this.modularChainInfos.filter((modularChainInfo) => {
      if ("cosmos" in modularChainInfo && modularChainInfo.cosmos.hideInUI) {
        return false;
      }

      return true;
    });
  }

  @computed
  get groupedModularChainInfosInListUI() {
    return this.groupedModularChainInfos.filter((modularChainInfo) => {
      if ("cosmos" in modularChainInfo && modularChainInfo.cosmos.hideInUI) {
        return false;
      }

      return true;
    });
  }

  isEnabledChain(chainId: string): boolean {
    const chainIdentifier = ChainIdHelper.parse(chainId).identifier;
    return this.enabledChainIdentifiesMap.get(chainIdentifier) === true;
  }

  @computed
  protected get chainInfosInListUIMap(): Map<string, true> {
    const map = new Map<string, true>();
    for (const chainInfo of this.chainInfosInListUI) {
      map.set(chainInfo.chainIdentifier, true);
    }
    return map;
  }

  isInChainInfosInListUI(chainId: string): boolean {
    return (
      this.chainInfosInListUIMap.get(
        ChainIdHelper.parse(chainId).identifier
      ) === true
    );
  }

  @flow
  *toggleChainInfoInUI(...chainIds: string[]) {
    this.assertNetworkProjectionReady();
    const vaultId = this.keyRingStore.selectedKeyInfo?.id;
    if (!vaultId) return;

    const enabled = yield* toGenerator(
      this.requester.sendMessage(
        BACKGROUND_PORT,
        new ToggleChainsMsg(vaultId, chainIds)
      )
    );
    if (this.keyRingStore.selectedKeyInfo?.id === vaultId) {
      this._enabledChainIdentifiers = enabled;
    }
  }

  @flow
  *enableChainInfoInUI(...chainIds: string[]) {
    this.assertNetworkProjectionReady();
    const vaultId = this.keyRingStore.selectedKeyInfo?.id;
    if (vaultId) {
      yield* toGenerator(
        flowResult(this.enableChainInfoInUIWithVaultId(vaultId, ...chainIds))
      );
    }
  }

  @flow
  *enableChainInfoInUIWithVaultId(vaultId: string, ...chainIds: string[]) {
    this.assertNetworkProjectionReady();
    const msg = new EnableChainsMsg(vaultId, chainIds);
    const enabledChainIdentifiers = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (this.keyRingStore.selectedKeyInfo?.id === vaultId) {
      this._enabledChainIdentifiers = enabledChainIdentifiers;
    }
  }

  @flow
  *disableChainInfoInUI(...chainIds: string[]) {
    this.assertNetworkProjectionReady();
    const vaultId = this.keyRingStore.selectedKeyInfo?.id;
    if (vaultId) {
      yield* toGenerator(
        flowResult(this.disableChainInfoInUIWithVaultId(vaultId, ...chainIds))
      );
    }
  }

  @flow
  *disableChainInfoInUIWithVaultId(vaultId: string, ...chainIds: string[]) {
    this.assertNetworkProjectionReady();
    const msg = new DisableChainsMsg(vaultId, chainIds);
    const enabledChainIdentifiers = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (this.keyRingStore.selectedKeyInfo?.id === vaultId) {
      this._enabledChainIdentifiers = enabledChainIdentifiers;
    }
  }

  @flow
  *dismissNewTokenFoundInMain() {
    this.assertNetworkProjectionReady();
    const msg = new DismissNewTokenFoundInMainMsg(
      this.keyRingStore.selectedKeyInfo?.id ?? ""
    );

    const res = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );

    if (this.keyRingStore.selectedKeyInfo?.id === msg.vaultId) {
      this._tokenScans = res.tokenScans;
      this._tokenScansWithoutDismissed = res.tokenScansWithoutDismissed;
    }
  }

  @flow
  protected *init() {
    this._isInitializing = true;

    yield this.keyRingStore.waitUntilInitialized();

    // NetworkAuthority consumes the legacy last-view hint once, before its first
    // durable snapshot. Every surface thereafter hydrates that authority.
    const lastViewShowTestnet = yield* toGenerator(
      this.kvStore.get<boolean>("extension_last_view_show_testnet")
    );

    if (lastViewShowTestnet) {
      this.toggleShowTestnet(lastViewShowTestnet);
    }

    const lastTokenScanRevalidateTimestamp = yield* toGenerator(
      this.kvStore.get<Record<string, number>>(
        "lastTokenScanRevalidateTimestamp"
      )
    );
    if (lastTokenScanRevalidateTimestamp) {
      for (const [key, value] of Object.entries(
        lastTokenScanRevalidateTimestamp
      )) {
        runInAction(() => {
          this._lastTokenScanRevalidateTimestamp.set(key, value);
        });
      }
    }
    autorun(() => {
      autorun(() => {
        const js = toJS(this._lastTokenScanRevalidateTimestamp);
        const obj = Object.fromEntries(js);
        this.kvStore.set<Record<string, number>>(
          "lastTokenScanRevalidateTimestamp",
          obj
        );
      });
    });

    yield Promise.all([
      this.updateChainInfosFromBackground(),
      this.updateEnabledChainIdentifiersFromBackground(),
    ]);

    autorun(() => {
      // Change the enabled chain identifiers when the selected key info is changed.
      if (this.keyRingStore.selectedKeyInfo) {
        if (
          this._lastSyncedEnabledChainsVaultId ===
          this.keyRingStore.selectedKeyInfo.id
        ) {
          return;
        }
        this.updateEnabledChainIdentifiersFromBackground();
      }
    });

    // Only an accepted authoritative bundle releases initialization/queries.

    if (!this.projectionReady) return;

    // Must not wait!!
    if (!this.updateAllChainInfo) {
      this.tryUpdateEnabledChainInfos();
    } else {
      this.tryUpdateAllChainInfos();
    }
  }

  async tryUpdateEnabledChainInfos(): Promise<void> {
    this.assertNetworkProjectionReady();
    const msg = new TryUpdateEnabledChainInfosMsg();
    const updated = await this.requester.sendMessage(BACKGROUND_PORT, msg);
    if (updated) {
      await this.updateChainInfosFromBackground();
    }
  }

  async tryUpdateAllChainInfos(): Promise<void> {
    this.assertNetworkProjectionReady();
    const msg = new TryUpdateAllChainInfosMsg();
    const updated = await this.requester.sendMessage(BACKGROUND_PORT, msg);
    if (updated) {
      await this.updateChainInfosFromBackground();
    }
  }

  @flow
  *updateChainInfosFromBackground() {
    return yield* toGenerator(this.syncNetworkProjection());
  }

  @flow
  *enableVaultsWithCosmosAddress(chainId: string, bech32Address: string) {
    this.assertNetworkProjectionReady();
    const msg = new EnableVaultsWithCosmosAddressMsg(chainId, bech32Address);
    const res = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );

    const changed = res.find(
      (r) => r.vaultId === this.keyRingStore.selectedKeyInfo?.id
    );
    if (changed) {
      this._enabledChainIdentifiers = changed.newEnabledChains as string[];
    }
  }

  @flow
  *updateEnabledChainIdentifiersFromBackground() {
    if (!this.keyRingStore.selectedKeyInfo) {
      this._lastSyncedEnabledChainsVaultId = "";
      return;
    }

    const id = this.keyRingStore.selectedKeyInfo.id;
    const msg = new GetEnabledChainIdentifiersMsg(id);
    const enabled = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (this.keyRingStore.selectedKeyInfo?.id !== id) return;
    this._enabledChainIdentifiers = enabled;

    const getTokenScansResult = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, new GetTokenScansMsg(id))
    );

    if (this.keyRingStore.selectedKeyInfo?.id === getTokenScansResult.vaultId) {
      this._tokenScans = getTokenScansResult.tokenScans;
      this._tokenScansWithoutDismissed =
        getTokenScansResult.tokenScansWithoutDismissed;
    }

    (async () => {
      await new Promise<void>((resolve) => {
        const disposal = autorun(() => {
          if (this.keyRingStore.status === "unlocked") {
            resolve();

            if (disposal) {
              disposal();
            }
          }
        });
      });

      const lastTimestamp = this._lastTokenScanRevalidateTimestamp.get(id);
      if (
        lastTimestamp == null ||
        Date.now() - lastTimestamp > 5 * 60 * 60 * 1000
      ) {
        runInAction(() => {
          this._lastTokenScanRevalidateTimestamp.set(id, Date.now());
        });

        const res = await this.requester.sendMessage(
          BACKGROUND_PORT,
          new RevalidateTokenScansMsg(id)
        );

        if (res.vaultId === this.keyRingStore.selectedKeyInfo?.id) {
          runInAction(() => {
            this._tokenScans = res.tokenScans;
            this._tokenScansWithoutDismissed = res.tokenScansWithoutDismissed;
          });
        }
      }
    })();

    if (this.keyRingStore.selectedKeyInfo?.id === id) {
      this._lastSyncedEnabledChainsVaultId = id;
    }
  }

  // Enabled chains depends on the selected key info.
  // This process is automatically done when the selected key info is changed. (see init())
  // But, if you want to wait until the enabled chains are synced, you can use this getter.
  @computed
  get isEnabledChainsSynced(): boolean {
    return !!(
      this.keyRingStore.selectedKeyInfo &&
      this.keyRingStore.selectedKeyInfo.id ===
        this._lastSyncedEnabledChainsVaultId
    );
  }

  get lastSyncedEnabledChainsVaultId(): string {
    return this._lastSyncedEnabledChainsVaultId;
  }

  // Enabled chains depends on the selected key info.
  // This process is automatically done when the selected key info is changed. (see init())
  // But, if you want to wait until the enabled chains are synced, you can use this method.
  async waitSyncedEnabledChains(): Promise<void> {
    if (
      this.keyRingStore.selectedKeyInfo &&
      this.keyRingStore.selectedKeyInfo.id ===
        this._lastSyncedEnabledChainsVaultId
    ) {
      return;
    }

    return new Promise((resolve) => {
      const disposal = autorun(() => {
        if (
          this.keyRingStore.selectedKeyInfo &&
          this.keyRingStore.selectedKeyInfo.id ===
            this._lastSyncedEnabledChainsVaultId
        ) {
          resolve();

          if (disposal) {
            disposal();
          }
        }
      });
    });
  }

  @computed
  get chainInfosInUI() {
    return this.chainInfos.filter((chainInfo) => {
      if (chainInfo.hideInUI) {
        return false;
      }
      const chainIdentifier = ChainIdHelper.parse(chainInfo.chainId).identifier;
      return this.enabledChainIdentifiesMap.get(chainIdentifier);
    });
  }

  @computed
  get chainInfosWithUIConfig() {
    return this.chainInfos.map((chainInfo) => {
      if (this.disabledChainInfosInUI.includes(chainInfo)) {
        return {
          chainInfo,
          disabled: true,
        };
      } else {
        return {
          chainInfo,
          disabled: false,
        };
      }
    });
  }

  @computed
  protected get enabledChainInfosInUI() {
    return this.chainInfos.filter(
      (chainInfo) =>
        !this.chainInfoInUIConfig.disabledChains.includes(
          ChainIdHelper.parse(chainInfo.chainId).identifier
        )
    );
  }

  @computed
  get disabledChainInfosInUI() {
    return this.chainInfos.filter((chainInfo) =>
      this.chainInfoInUIConfig.disabledChains.includes(
        ChainIdHelper.parse(chainInfo.chainId).identifier
      )
    );
  }

  get selectedChainId(): string {
    return this._selectedChainId;
  }

  get showTestnet(): boolean {
    return this._showTestnet;
  }

  // Keep the legacy void-response public message. Its awaited response is a
  // durable commit; the atomic read supplies the committed authority ACK.
  protected async requestSelectedChainAck(
    chainId: string,
    expectedSelection?: NetworkAuthoritySnapshot
  ) {
    let selection: NetworkAuthoritySnapshot;
    if (expectedSelection) {
      selection = await this.requester.sendMessage(
        BACKGROUND_PORT,
        new SelectSelectedChainMsg(chainId, expectedSelection)
      );
    } else {
      await this.requester.sendMessage(
        BACKGROUND_PORT,
        new SetSelectedChainMsg(chainId)
      );
      const bundle = await this.requester.sendMessage(
        BACKGROUND_PORT,
        new GetNetworkProjectionMsg()
      );
      selection = bundle.selection;
    }
    const decision = applySelectedChainAuthority(
      { chainId: this._selectedChainId, revision: this._acceptedRevision },
      selection
    );
    if (decision === "stale" || decision === "protocol-violation") {
      await this.syncNetworkProjection();
      throw new Error("network_selection_invalid_ack");
    }
    if (selection.chainId !== chainId) {
      // Another surface committed a later selection. Project it; never claim it
      // was the requested ACK, persist the requested id, or restore stale state.
      await this.syncNetworkProjection();
      throw new Error("network_selection_superseded");
    }
    return selection;
  }

  get selectionSnapshot(): NetworkAuthoritySnapshot {
    return { chainId: this.selectedChainId, revision: this.acceptedRevision };
  }

  async selectChain(
    chainId: string,
    expectedSelection?: NetworkAuthoritySnapshot
  ): Promise<void> {
    this.assertNetworkProjectionReady();
    return flowResult(this.selectChainAndPersist(chainId, expectedSelection));
  }

  @flow
  *selectChainAndPersist(
    chainId: string,
    expectedSelection?: NetworkAuthoritySnapshot
  ) {
    this.assertNetworkProjectionReady();
    yield* selectChainAndPersistWiring(
      {
        sendSelectSelectedChain: (id) =>
          this.requestSelectedChainAck(id, expectedSelection),
        syncProjection: () => this.syncNetworkProjection(),
        saveLastViewChainId: () => {
          if (this.selectedChainId !== chainId)
            throw new Error("network_selection_superseded");
          return flowResult(this.saveLastViewChainId());
        },
      },
      chainId
    );
  }

  @action
  toggleShowTestnet(value: boolean) {
    this._showTestnet = value;
    this.saveLastViewShowTestnet();
  }

  @computed
  get current(): IChainInfoImpl<ChainInfoWithCoreTypes> {
    if (this.hasChain(this._selectedChainId)) {
      return this.getChain(this._selectedChainId);
    }

    return this.chainInfos[0];
  }

  @flow
  *saveLastViewChainId() {
    yield this.kvStore.set<string>(
      "extension_last_view_chain_id",
      this._selectedChainId
    );
  }

  @flow
  *saveLastViewShowTestnet() {
    yield this.kvStore.set<boolean>(
      "extension_last_view_show_testnet",
      this._showTestnet
    );
  }

  @flow
  protected *getChainInfosFromBackground() {
    return yield* toGenerator(this.syncNetworkProjection());
  }

  @flow
  *removeChainInfo(chainId: string) {
    this.assertNetworkProjectionReady();
    const msg = new RemoveSuggestedChainInfoMsg(chainId);
    yield* toGenerator(this.requester.sendMessage(BACKGROUND_PORT, msg));
    return yield* toGenerator(this.syncNetworkProjection());
  }

  @flow
  *addCustomChainInfo(chainInfo: ChainInfo) {
    this.assertNetworkProjectionReady();
    const msg = new SuggestChainInfoMsg(chainInfo);
    yield* toGenerator(this.requester.sendMessage(BACKGROUND_PORT, msg));

    return yield* toGenerator(this.syncNetworkProjection());
  }

  @flow
  *tryUpdateChain(_chainId: string) {
    this.assertNetworkProjectionReady();
    const msg = new TryUpdateAllChainInfosMsg();
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (result) {
      yield this.getChainInfosFromBackground();
    }
  }

  @flow
  *setChainEndpoints(
    chainId: string,
    rpc: string | undefined,
    rest: string | undefined
  ) {
    this.assertNetworkProjectionReady();
    const msg = new SetChainEndpointsMsg(chainId, rpc, rest, undefined);
    const latch = createEndpointsQueryRefreshLatch();
    armEndpointsQueryRefresh(latch);
    this.endpointsQueryRefreshLatches.add(latch);
    try {
      yield* toGenerator(this.requester.sendMessage(BACKGROUND_PORT, msg));
    } catch (error) {
      this.endpointsQueryRefreshLatches.delete(latch);
      throw error;
    }
    const outcome = yield* toGenerator(this.syncNetworkProjection());
    noteEndpointsMutationSyncOutcome(latch, outcome);
    if (!latch.pending) this.endpointsQueryRefreshLatches.delete(latch);
    return outcome;
  }

  @flow
  *resetChainEndpoints(chainId: string) {
    this.assertNetworkProjectionReady();
    const latch = createEndpointsQueryRefreshLatch();
    armEndpointsQueryRefresh(latch);
    this.endpointsQueryRefreshLatches.add(latch);
    try {
      yield* toGenerator(
        this.requester.sendMessage(
          BACKGROUND_PORT,
          new ClearChainEndpointsMsg(chainId)
        )
      );
    } catch (error) {
      this.endpointsQueryRefreshLatches.delete(latch);
      throw error;
    }
    const outcome = yield* toGenerator(this.syncNetworkProjection());
    noteEndpointsMutationSyncOutcome(latch, outcome);
    if (!latch.pending) this.endpointsQueryRefreshLatches.delete(latch);
    return outcome;
  }

  // I use Async, Await because it doesn't change the state value.
  async clearClearAllSuggestedChainInfos() {
    this.assertNetworkProjectionReady();
    const msg = new ClearAllSuggestedChainInfosMsg();
    await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }

  // I use Async, Await because it doesn't change the state value.
  async clearAllChainEndpoints() {
    this.assertNetworkProjectionReady();
    const msg = new ClearAllChainEndpointsMsg();
    await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }
}
