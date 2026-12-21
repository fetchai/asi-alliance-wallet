import {
  observable,
  computed,
  makeObservable,
  flow,
  flowResult,
  runInAction,
} from "mobx";

import {
  IChainInfoImpl,
  ChainStore as BaseChainStore,
  DeferInitialQueryController,
  ObservableQuery,
} from "@keplr-wallet/stores";

import { ChainInfo } from "@keplr-wallet/types";
import {
  ChainInfoWithCoreTypes,
  GetNetworkProjectionMsg,
  GetEnabledChainIdentifiersMsg,
  TryUpdateEnabledChainInfosMsg,
  EnableChainsMsg,
  DisableChainsMsg,
  NetworkProjection,
  NetworkAuthoritySnapshot,
  RemoveSuggestedChainInfoMsg,
  TryUpdateAllChainInfosMsg,
  SetChainEndpointsMsg,
  ClearChainEndpointsMsg,
  SelectSelectedChainMsg,
} from "@keplr-wallet/background";
// Workspace resolution: getDefaultFallbackChainId lives in
// packages/background/src/chains/default-chain.ts and is not re-exported from
// the @keplr-wallet/background root. Mobile tsconfig paths / jest
// moduleNameMapper map this subpath to the in-repo build.
import { getDefaultFallbackChainId } from "@keplr-wallet/background/chains/default-chain";
import { BACKGROUND_PORT } from "@keplr-wallet/router";

import { MessageRequester } from "@keplr-wallet/router";
import {
  KVStore,
  toGenerator,
  createNetworkProjectionController,
  createProjectionHydrationGate,
  applyNetworkProjectionBundle,
  applySelectedChainAuthority,
  armEndpointsQueryRefresh,
  createEndpointsQueryRefreshLatch,
  noteEndpointsMutationSyncOutcome,
  shouldRefreshQueriesOnAcceptedApply,
  type EndpointsQueryRefreshLatch,
  type NetworkProjectionController,
  type ProjectionHydrationGate,
  type ProjectionApplyResult,
  type ProjectionSyncOutcome,
} from "@keplr-wallet/common";
import { ChainIdHelper } from "@keplr-wallet/cosmos";
import { selectChainAndPersistWiring } from "./select-chain-and-persist-wiring";
import {
  pickFallbackWhenHidingChains,
  toChainIdentifierSet,
} from "./chain-ui-visibility";

export class ChainStore extends BaseChainStore<ChainInfoWithCoreTypes> {
  @observable
  protected _selectedChainId: string;

  /** 0 = placeholder / not yet projected from background. */
  @observable
  protected _acceptedRevision: number = 0;

  @observable
  protected _acceptedConfigGeneration: number = 0;

  @observable
  protected _isInitializing: boolean = false;

  @observable
  protected chainInfoInUIConfig: {
    disabledChains: string[];
  };

  protected readonly projectionController: NetworkProjectionController;
  protected readonly projectionHydrationGate: ProjectionHydrationGate;
  // Each write owns its completion and retry state. Another mutation may still
  // be awaiting delivery when an earlier mutation's projection finishes.
  protected readonly endpointsQueryRefreshLatches =
    new Set<EndpointsQueryRefreshLatch>();
  protected readonly initialization: Promise<void>;
  @observable
  showTestnet = false;

  @observable.ref
  private vaultVisibility?: { vaultId: string; enabled: Set<string> };
  private visibilityRequest = 0;
  private initialVisibility: string[] | undefined;

  constructor(
    protected readonly kvStore: KVStore,
    embedChainInfos: ChainInfo[],
    protected readonly requester: MessageRequester,
    protected readonly deferInitialQueryController: DeferInitialQueryController,
    private readonly selectedVaultId: () => string | undefined = () => undefined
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

    this.projectionController =
      createNetworkProjectionController<NetworkProjection>({
        pullBundle: () => this.pullProjectionBundle(),
        applyBundle: (bundle) => this.applyProjectionBundle(bundle),
        onPullError: (error) => {
          console.warn("[ChainStore] network projection pull failed:", error);
        },
      });

    this.projectionHydrationGate = createProjectionHydrationGate({
      releaseInitialQueries: () => {
        this.deferInitialQueryController.ready();
      },
      setInitializing: (value) => {
        runInAction(() => {
          this._isInitializing = value;
        });
      },
      onFirstSuccess: () => {
        void flowResult(this.saveLastViewChainId()).catch((error) => {
          console.warn(
            "[ChainStore] Failed to persist hydrated selection:",
            error
          );
        });
      },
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
    return this.projectionController.projectionReady;
  }

  assertNetworkProjectionReady(): void {
    if (!this.projectionReady) {
      throw new Error("network_projection_not_ready");
    }
  }

  /** One controller per ChainStore; UI surfaces call invalidate/syncNow. */
  getNetworkProjectionController(): NetworkProjectionController {
    return this.projectionController;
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

  @computed
  get chainInfosInUI() {
    return this.enabledChainInfosInUI;
  }

  @computed
  get cosmosChainInfosInUI() {
    return this.chainInfosInUI.filter(
      (chain) =>
        !chain.hideInUI &&
        !chain.beta &&
        !chain.chainId.startsWith("eip155:") &&
        (this.showTestnet || !chain.isTestnet)
    );
  }

  @flow
  *toggleShowTestnet(value: boolean) {
    this.showTestnet = value;
    yield this.kvStore.set("mobile_last_view_show_testnet", value);
  }

  // Before unlock the legacy visibility snapshot keeps cold boot independent
  // of keyring interaction. Once unlocked, use the active vault's settings.
  isEnabledChain(chainId: string): boolean {
    const id = ChainIdHelper.parse(chainId).identifier;
    const visibility = this.vaultVisibility;
    if (visibility && visibility.vaultId === this.selectedVaultId()) {
      return visibility.enabled.has(id);
    }
    return !this.chainInfoInUIConfig.disabledChains.includes(id);
  }

  @computed
  get chainInfosWithUIConfig() {
    return this.chainInfos.map((chainInfo) => ({
      chainInfo,
      disabled: !this.isEnabledChain(chainInfo.chainId),
    }));
  }

  @computed
  protected get enabledChainInfosInUI() {
    return this.chainInfos.filter((chain) =>
      this.isEnabledChain(chain.chainId)
    );
  }

  @computed
  get disabledChainInfosInUI() {
    return this.chainInfos.filter(
      (chain) => !this.isEnabledChain(chain.chainId)
    );
  }

  async refreshVaultNetworks(vaultId: string): Promise<void> {
    const request = ++this.visibilityRequest;
    const enabled = await this.requester.sendMessage(
      BACKGROUND_PORT,
      new GetEnabledChainIdentifiersMsg(vaultId)
    );
    if (!this.applyVisibility(request, vaultId, enabled)) return;
    if (
      this.projectionReady &&
      (this.current.hideInUI || !this.isEnabledChain(this.current.chainId))
    ) {
      const fallback = this.cosmosChainInfosInUI[0];
      if (fallback)
        await flowResult(this.selectChainAndPersist(fallback.chainId));
    }
  }

  private applyVisibility(
    request: number,
    vaultId: string,
    enabled: string[]
  ): boolean {
    if (
      this.projectionController.disposed ||
      request !== this.visibilityRequest ||
      this.selectedVaultId() !== vaultId
    )
      return false;
    runInAction(() => {
      this.vaultVisibility = { vaultId, enabled: new Set(enabled) };
    });
    return true;
  }

  async tryUpdateEnabledChainInfos(): Promise<void> {
    const updated = await this.requester.sendMessage(
      BACKGROUND_PORT,
      new TryUpdateEnabledChainInfosMsg()
    );
    if (updated) await this.syncNetworkProjection();
  }

  @flow
  *toggleChainInfoInUI(chainId: string) {
    yield flowResult(
      this.toggleMultipleChainInfoInUI([chainId], !this.isEnabledChain(chainId))
    );
  }

  @flow
  *toggleMultipleChainInfoInUI(chainIds: string[], isVisible: boolean) {
    const vaultId = this.selectedVaultId();
    if (!vaultId || !chainIds.length) return;
    const hideIdentifiers = toChainIdentifierSet(chainIds);
    const selectedIdentifier = ChainIdHelper.parse(
      this.current.chainId
    ).identifier;
    if (!isVisible && hideIdentifiers.has(selectedIdentifier)) {
      const otherChainId = pickFallbackWhenHidingChains(
        this.cosmosChainInfosInUI.map((c) => c.chainId),
        chainIds
      );
      if (!otherChainId) return;
      // Do not disable the current network until the background has both
      // acknowledged the switch and published its replacement.
      yield flowResult(this.selectChainAndPersist(otherChainId));
      if (
        this.selectedChainId !== otherChainId ||
        this.selectedVaultId() !== vaultId
      )
        return;
    }
    const request = ++this.visibilityRequest;
    const msg = isVisible
      ? new EnableChainsMsg(vaultId, chainIds)
      : new DisableChainsMsg(vaultId, chainIds);
    const enabled = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    this.applyVisibility(request, vaultId, enabled);
  }

  get selectedChainId(): string {
    return this._selectedChainId;
  }

  get selectionSnapshot(): NetworkAuthoritySnapshot {
    return { chainId: this.selectedChainId, revision: this.acceptedRevision };
  }

  /**
   * Await the durable background ACK, then reject any ack that lost the
   * authority race (stale revision / protocol violation / superseded chainId)
   * before anything local is persisted.
   */
  protected async requestSelectedChainAck(
    chainId: string
  ): Promise<NetworkAuthoritySnapshot> {
    const msg = new SelectSelectedChainMsg(chainId);
    const selection: NetworkAuthoritySnapshot =
      await this.requester.sendMessage(BACKGROUND_PORT, msg);

    const decision = applySelectedChainAuthority(
      { chainId: this._selectedChainId, revision: this._acceptedRevision },
      selection
    );
    if (decision === "stale" || decision === "protocol-violation") {
      await this.syncNetworkProjection();
      throw new Error("network_selection_invalid_ack");
    }
    if (selection.chainId !== chainId) {
      // Another surface committed a later selection. Project it; never claim
      // it was the requested ACK, persist the requested id, or restore stale
      // state.
      await this.syncNetworkProjection();
      throw new Error("network_selection_superseded");
    }
    return selection;
  }

  @flow
  *selectChainAndPersist(chainId: string) {
    this.assertNetworkProjectionReady();
    yield* selectChainAndPersistWiring(
      {
        sendSelectSelectedChain: (id) => this.requestSelectedChainAck(id),
        syncProjection: () => this.projectionController.syncNow(),
        saveLastViewChainId: () => {
          if (this.selectedChainId !== chainId) {
            throw new Error("network_selection_superseded");
          }
          return flowResult(this.saveLastViewChainId());
        },
      },
      chainId
    );
  }

  dispose(): void {
    this.projectionController.dispose();
  }

  protected async pullProjectionBundle(): Promise<NetworkProjection> {
    const msg = new GetNetworkProjectionMsg();
    const [bundle, visibility, showTestnet] = await Promise.all([
      this.requester.sendMessage(BACKGROUND_PORT, msg),
      this.projectionHydrationGate.hasReleasedInitialQueries
        ? undefined
        : this.kvStore.get<{ disabledChains: string[] }>(
            "chain_info_in_ui_config"
          ),
      this.projectionHydrationGate.hasReleasedInitialQueries
        ? undefined
        : this.kvStore.get<boolean>("mobile_last_view_show_testnet"),
    ]);
    if (showTestnet !== undefined)
      runInAction(() => {
        this.showTestnet = showTestnet;
      });
    const disabledChains = visibility?.disabledChains;
    this.initialVisibility = Array.isArray(disabledChains)
      ? disabledChains
      : undefined;
    return bundle;
  }

  protected applyProjectionBundle(
    bundle: NetworkProjection
  ): ProjectionApplyResult {
    if (this.projectionController.disposed) {
      return "rejected";
    }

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
          // Apply both registries in the same MobX action, keeping the
          // background bundle intact.
          setChainInfos: () =>
            this.setEmbeddedChainInfosV2({
              chainInfos: bundle.chainInfos,
              modulrChainInfos: bundle.modularChainInfos,
            }),
          onProtocolViolation: (local, incoming) => {
            console.error(
              "[ChainStore] equal revision with different chainId from background",
              {
                local: local.chainId,
                incoming: incoming.chainId,
                revision: incoming.revision,
              }
            );
          },
        },
        {
          selection: bundle.selection,
          configGeneration: bundle.configGeneration,
          chainInfos: [...bundle.chainInfos, ...bundle.modularChainInfos],
        }
      )
    );

    if (result === "protocol-violation" || result === "stale") {
      return "rejected";
    }

    if (!this.projectionHydrationGate.hasReleasedInitialQueries) {
      runInAction(() => {
        this.chainInfoInUIConfig.disabledChains =
          this.initialVisibility ??
          this.chainInfos
            .filter((chainInfo) => chainInfo.hideInUI)
            .map(
              (chainInfo) => ChainIdHelper.parse(chainInfo.chainId).identifier
            );
      });
    }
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

  private hasChainSafe(chainId: string): boolean {
    try {
      return this.hasChain(chainId);
    } catch {
      return false;
    }
  }

  @computed
  get current(): IChainInfoImpl<ChainInfoWithCoreTypes> {
    if (this.hasChainSafe(this._selectedChainId)) {
      return this.getChain(this._selectedChainId);
    }

    return this.chainInfos[0];
  }

  @flow
  *saveLastViewChainId() {
    yield this.kvStore.set<string>("last_view_chain_id", this._selectedChainId);
  }

  @flow
  protected *init() {
    this._isInitializing = true;

    // Do not release queries or clear isInitializing until the first successful
    // authoritative pull (see projectionHydrationGate.onPullSucceeded).
    yield* toGenerator(this.projectionController.syncNow());
  }

  @flow
  *removeChainInfo(chainId: string) {
    this.assertNetworkProjectionReady();
    if (
      this.hasChainSafe(chainId) &&
      ChainIdHelper.parse(this._selectedChainId).identifier ===
        ChainIdHelper.parse(chainId).identifier
    ) {
      const other = this.chainInfosInUI.find(
        (chainInfo) =>
          ChainIdHelper.parse(chainInfo.chainId).identifier !==
          ChainIdHelper.parse(chainId).identifier
      );
      const fallback =
        other?.chainId ||
        getDefaultFallbackChainId(this.chainInfos) ||
        this.chainInfos.find(
          (c) =>
            ChainIdHelper.parse(c.chainId).identifier !==
            ChainIdHelper.parse(chainId).identifier
        )?.chainId;

      if (!fallback) {
        throw new Error("Can't remove the only available network");
      }

      yield flowResult(this.selectChainAndPersist(fallback));
    }

    const msg = new RemoveSuggestedChainInfoMsg(chainId);
    yield* toGenerator(this.requester.sendMessage(BACKGROUND_PORT, msg));
    return yield* toGenerator(this.projectionController.syncNow());
  }

  @flow
  *tryUpdateChain(_chainId: string) {
    this.assertNetworkProjectionReady();
    const msg = new TryUpdateAllChainInfosMsg();
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (result) {
      yield* toGenerator(this.syncNetworkProjection());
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
}
