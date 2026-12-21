import type { SignSwitchExpectedTicket } from "./messages";
import {
  checkChainFeatures,
  CurrencySchema,
  validateBasicChainInfoType,
} from "@keplr-wallet/chain-validator";
import {
  DenomHelper,
  KVStore,
  PrefixKVStore,
  sortedJsonByKeyStringify,
} from "@keplr-wallet/common";
import { Bech32Address, ChainIdHelper } from "@keplr-wallet/cosmos";
import { Env, WEBPAGE_PORT } from "@keplr-wallet/router";
import { simpleFetch } from "@keplr-wallet/simple-fetch";
import {
  BitcoinChainInfo,
  ChainInfo,
  ChainInfoWithoutEndpoints,
  EVMInfo,
  ModularChainInfo,
  StarknetChainInfo,
} from "@keplr-wallet/types";
import {
  action,
  computed,
  makeObservable,
  observable,
  runInAction,
  toJS,
} from "mobx";
import { computedFn } from "mobx-utils";
import { AnalyticsService } from "../analytics";
import { InteractionService } from "../interaction";
import { getBasicAccessPermissionType, PermissionService } from "../permission";
import { runIfOnlyAppStart } from "../utils";
import { SuggestChainInfoMsg, SwitchNetworkByChainIdMsg } from "./messages";
import type { NetworkProjection } from "./messages";
import {
  NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
  notifyNetworkSurfacesSyncListeners,
} from "./network-surfaces-sync-fanout";
import { ChainInfoWithCoreTypes, ChainInfoWithSuggestedOptions } from "./types";

import {
  RegisteredChainFamily,
  resolveRegisteredChainFamily,
} from "./network-family";
import { NetworkAuthority, NetworkAuthoritySnapshot } from "./authority";
import { getDefaultFallbackChainId } from "./default-chain";
import {
  issueSignSwitchTicket,
  isSignSwitchTicketValid,
  SignSwitchTicket,
} from "./sign-switch-ticket";

/** Key-value stores the chains migration reads, including the extension UI's legacy last-view hint. */
export function createChainsMigrationStores(
  storeCreator: (prefix: string) => KVStore
): {
  kvStore: KVStore;
  updaterKVStore: KVStore;
  readLegacyLastViewChainId: () => Promise<string | undefined>;
} {
  const legacyUIStore = storeCreator("store_chains");
  return {
    kvStore: storeCreator("chains"),
    updaterKVStore: storeCreator("updator"),
    readLegacyLastViewChainId: async () => {
      const hint = await legacyUIStore.get<unknown>(
        "extension_last_view_chain_id"
      );
      return typeof hint === "string" && hint.length > 0 ? hint : undefined;
    },
  };
}

type ChainRemovedHandler = (chainInfo: ChainInfo) => void;
type ChainSuggestedHandler = (
  chainInfo: ChainInfo,
  options?: Record<string, any>
) => void | Promise<void>;
type UpdatedChainInfo = Pick<ChainInfo, "chainId" | "features">;
type ProjectionState = {
  version: 1;
  configGeneration: number;
  suggested: ChainInfoWithSuggestedOptions[];
  repo: ChainInfo[];
  updated: UpdatedChainInfo[];
  endpoints: {
    chainId: string;
    rpc?: string;
    rest?: string;
    evmRpc?: string;
  }[];
};
type DurableProjection = NetworkAuthoritySnapshot & {
  projection?: ProjectionState;
};

/** Only the authority startup boundary may recover from this failure. */
export class NetworkAuthorityInitializationError extends Error {
  constructor(error: unknown) {
    super(`Network authority unavailable: ${String(error)}`);
    this.name = "NetworkAuthorityInitializationError";
  }
}

export class ChainsService {
  static getEVMInfo(chainInfo: ChainInfo): EVMInfo | undefined {
    return chainInfo.evm;
  }

  @observable.ref
  protected embedChainInfos: ReadonlyArray<ChainInfoWithCoreTypes>;
  /**
   * Single owner of the committed selected chain: durable `{ chainId, revision }`
   * plus a FIFO commit queue shared with registry add/remove commits.
   */
  protected readonly networkAuthority: NetworkAuthority;
  private configGeneration = 0;
  private readonly runtimeObservers = new Set<
    (snapshot: NetworkAuthoritySnapshot, configGeneration: number) => void
  >();

  subscribeRuntimeContext(
    handler: (
      snapshot: NetworkAuthoritySnapshot,
      configGeneration: number
    ) => void
  ): () => void {
    this.runtimeObservers.add(handler);
    return () => {
      this.runtimeObservers.delete(handler);
    };
  }

  async getRuntimeContext(): Promise<{
    snapshot: NetworkAuthoritySnapshot;
    configGeneration: number;
  }> {
    const projection = await this.getNetworkProjection();
    return {
      snapshot: projection.selection,
      configGeneration: projection.configGeneration,
    };
  }
  private projectionRestored = false;
  private retryAuthorityInitialization = false;
  private signSwitchTicket: SignSwitchTicket | null = null;
  @observable.ref
  protected modularChainInfos: ReadonlyArray<ModularChainInfo>;

  @observable.ref
  protected updatedChainInfos: UpdatedChainInfo[] = [];
  protected updatedChainInfoKVStore: KVStore;

  @observable.ref
  protected suggestedChainInfos: ChainInfoWithSuggestedOptions[] = [];
  protected suggestedChainInfoKVStore: KVStore;

  @observable.ref
  protected repoChainInfos: ChainInfo[] = [];
  protected repoChainInfoKVStore: KVStore;

  @observable.ref
  protected endpoints: {
    chainId: string;
    rpc?: string;
    rest?: string;
    evmRpc?: string;
  }[] = [];
  protected endpointsKVStore: KVStore;

  protected onChainRemovedHandlers: ChainRemovedHandler[] = [];
  protected onChainSuggestedHandlers: ChainSuggestedHandler[] = [];

  constructor(
    protected readonly kvStore: KVStore,
    protected readonly migrationKVStore: {
      kvStore: KVStore;
      updaterKVStore: KVStore;
      readLegacyLastViewChainId?: () => Promise<string | undefined>;
    },
    // embedChainInfos는 실행 이후에 변경되어서는 안된다.
    embedModularChainInfos: ReadonlyArray<
      ModularChainInfo | ChainInfoWithCoreTypes
    >,
    protected readonly suggestChainPrivilegedOrigins: string[],
    protected readonly communityChainInfoRepo: {
      readonly organizationName: string;
      readonly repoName: string;
      readonly branchName: string;
      readonly alternativeURL?: string;
    },
    protected readonly analyticsService: AnalyticsService,
    protected readonly interactionService: InteractionService,
    protected readonly afterInitFn:
      | ((
          service: ChainsService,
          lastEmbedChainInfos: ChainInfoWithCoreTypes[]
        ) => void | Promise<void>)
      | undefined
  ) {
    this.modularChainInfos = embedModularChainInfos.map((modularChainInfo) => {
      if ("currencies" in modularChainInfo) {
        return {
          chainId: modularChainInfo.chainId,
          chainName: modularChainInfo.chainName,
          chainSymbolImageUrl: modularChainInfo.chainSymbolImageUrl,
          cosmos: modularChainInfo,
        };
      }
      return modularChainInfo;
    });
    this.embedChainInfos = embedModularChainInfos
      .filter(
        (modularChainInfo) =>
          "currencies" in modularChainInfo || "cosmos" in modularChainInfo
      )
      .map((modularChainInfo) => {
        if ("currencies" in modularChainInfo) {
          return modularChainInfo;
        }
        if (!("cosmos" in modularChainInfo)) {
          throw new Error("Can't be happen");
        }
        return {
          ...modularChainInfo.cosmos,
        };
      });

    this.updatedChainInfoKVStore = new PrefixKVStore(
      kvStore,
      "updatedChainInfo"
    );
    this.suggestedChainInfoKVStore = new PrefixKVStore(
      kvStore,
      "suggestedChainInfo"
    );
    this.repoChainInfoKVStore = new PrefixKVStore(kvStore, "repoChainInfo");
    this.endpointsKVStore = new PrefixKVStore(kvStore, "endpoints");

    this.suggestChainPrivilegedOrigins = this.suggestChainPrivilegedOrigins.map(
      (origin) => {
        return new URL(origin).origin;
      }
    );

    makeObservable(this);

    this.networkAuthority = new NetworkAuthority({
      kvStore: {
        get: async <T>(key: string): Promise<T | undefined> => {
          // A startup read may fail before legacy registry loading. Retry that
          // same initialization before authority hydration can choose a fallback.
          if (this.retryAuthorityInitialization) await this.init();
          const stored = await this.kvStore.get<T>(key);
          if (
            key === NetworkAuthority.SNAPSHOT_KV_KEY &&
            !this.projectionRestored
          ) {
            this.restoreProjection(stored as DurableProjection | undefined);
          }
          return stored;
        },
        set: async (key: string, value: unknown): Promise<void> => {
          if (key === NetworkAuthority.SNAPSHOT_KV_KEY && value) {
            if (
              typeof value !== "object" ||
              !("chainId" in value) ||
              typeof value.chainId !== "string" ||
              !("revision" in value) ||
              typeof value.revision !== "number"
            ) {
              throw new Error("Invalid authority snapshot commit");
            }
            await this.saveProjection(
              { chainId: value.chainId, revision: value.revision },
              this.projectionState()
            );
          } else {
            await this.kvStore.set(key, value);
          }
        },
      },
      migrateRestoredSnapshot: async (snapshot) => {
        if (!this.projectionRestored) {
          await this.saveProjection(snapshot, this.projectionState());
          this.projectionRestored = true;
        }
      },
      registry: {
        getChainInfos: async () =>
          this.getModularChainInfos().map((modularChainInfo) => ({
            chainId: modularChainInfo.chainId,
            features:
              "cosmos" in modularChainInfo
                ? modularChainInfo.cosmos.features
                : undefined,
          })),
        findCanonicalChainId: async (chainId: string) =>
          this.getModularChainInfo(chainId)?.chainId,
        commitAddChain: async (chainInfo: ChainInfoWithSuggestedOptions) => {
          await this.commitRegistryAddChain(chainInfo);
        },
        commitRemoveChain: async (chainId: string) => {
          await this.commitRegistryRemoveChain(chainId);
        },
      },
      readLegacyLastViewChainId:
        this.migrationKVStore.readLegacyLastViewChainId ??
        (async () => undefined),
      resolveFallbackChainId: (chainInfos) =>
        getDefaultFallbackChainId(chainInfos),
      publisher: {
        publishInternalSurfacesSync: (snapshot) => {
          this.broadcastNetworkSurfacesSync(snapshot);
        },
        publishWebpageNetworkChanged: () => {
          this.interactionService.dispatchEvent(
            WEBPAGE_PORT,
            "network-changed",
            {}
          );
          this.interactionService.dispatchEvent(
            WEBPAGE_PORT,
            "keystore-changed",
            {}
          );
        },
      },
    });
  }

  async init(): Promise<void> {
    // Registry loading must finish before authority hydration can commit a snapshot.
    this.retryAuthorityInitialization = true;
    // Once present, the committed envelope is the sole recovery source. Staged
    // component writes may belong to an operation whose final commit failed.
    let durable: DurableProjection | undefined;
    try {
      durable = await this.kvStore.get<DurableProjection>(
        NetworkAuthority.SNAPSHOT_KV_KEY
      );
      this.restoreProjection(durable);
    } catch (error) {
      this.retryAuthorityInitialization = true;
      throw new NetworkAuthorityInitializationError(error);
    }
    if (!durable?.projection) {
      // A failed migration may have populated only some in-memory components.
      // Rebuild every component on retry instead of appending to partial state.
      runInAction(() => {
        this.suggestedChainInfos = [];
        this.repoChainInfos = [];
        this.updatedChainInfos = [];
        this.endpoints = [];
      });
      const migrated = await this.kvStore.get<boolean>("migration/v1");
      if (!migrated) {
        const legacySuggestedChainInfos =
          await this.migrationKVStore.kvStore.get<
            ChainInfoWithSuggestedOptions[]
          >("chain-infos");

        if (legacySuggestedChainInfos) {
          const filtered = legacySuggestedChainInfos.filter((chainInfo) => {
            return !this.embedChainInfos.some(
              (embed) =>
                ChainIdHelper.parse(embed.chainId).identifier ===
                ChainIdHelper.parse(chainInfo.chainId).identifier
            );
          });

          for (const chainInfo of filtered) {
            runInAction(() => {
              this.suggestedChainInfos = [
                ...this.suggestedChainInfos,
                chainInfo,
              ];
            });
          }

          const chainInfos = this.embedChainInfos.concat(filtered);

          for (const chainInfo of chainInfos) {
            const chainIdentifier = ChainIdHelper.parse(
              chainInfo.chainId
            ).identifier;

            const repoUpdatedChainInfo =
              await this.migrationKVStore.updaterKVStore.get<ChainInfo>(
                "updated-chain-info/" + chainIdentifier
              );

            if (repoUpdatedChainInfo) {
              try {
                const validated = await validateBasicChainInfoType(
                  repoUpdatedChainInfo
                );
                runInAction(() => {
                  this.repoChainInfos = [...this.repoChainInfos, validated];
                });
              } catch (e) {
                console.log(e);
              }
            }

            const localUpdatedChainInfo =
              await this.migrationKVStore.updaterKVStore.get<
                Partial<ChainInfo>
              >(chainIdentifier);
            if (localUpdatedChainInfo) {
              this.setUpdatedChainInfo(chainInfo.chainId, {
                chainId: localUpdatedChainInfo.chainId,
                features: localUpdatedChainInfo.features,
              });
            }

            const endpoints = await this.migrationKVStore.updaterKVStore.get<{
              rpc: string | undefined;
              rest: string | undefined;
              evmRpc: string | undefined;
            }>("chain-info-endpoints/" + chainIdentifier);

            if (endpoints) {
              runInAction(() => {
                this.endpoints = [
                  ...this.endpoints,
                  { chainId: chainInfo.chainId, ...endpoints },
                ];
              });
            }
          }
        }

        // Await every imported component before the migration marker. Authority
        // hydration later commits this fully loaded state in one envelope.
        await this.suggestedChainInfoKVStore.set(
          "chainInfos",
          toJS(this.suggestedChainInfos)
        );
        await this.repoChainInfoKVStore.set(
          "chainInfos",
          toJS(this.repoChainInfos)
        );
        await this.updatedChainInfoKVStore.set(
          "chainInfos",
          toJS(this.updatedChainInfos)
        );
        await this.endpointsKVStore.set("endpoints", toJS(this.endpoints));
        await this.kvStore.set("migration/v1", true);
      }

      {
        const chainInfos = await this.updatedChainInfoKVStore.get<
          UpdatedChainInfo[]
        >("chainInfos");
        if (chainInfos) {
          runInAction(() => {
            this.updatedChainInfos = chainInfos;
          });
        }
      }

      {
        const chainInfos = await this.suggestedChainInfoKVStore.get<
          ChainInfo[]
        >("chainInfos");
        if (chainInfos) {
          runInAction(() => {
            // embedChainInfos에 있는 chainInfo는 suggestedChainInfos에 넣지 않는다.
            // embedChainInfos는 실행 이후에 변경되지 않기 때문에 여기서 처리해도 안전하다.
            this.suggestedChainInfos = chainInfos.filter(
              (chainInfo) =>
                !this.embedChainInfos.some(
                  (embedChainInfo) =>
                    ChainIdHelper.parse(chainInfo.chainId).identifier ===
                    ChainIdHelper.parse(embedChainInfo.chainId).identifier
                )
            );
          });
        }
      }

      {
        const chainInfos = await this.repoChainInfoKVStore.get<ChainInfo[]>(
          "chainInfos"
        );
        if (chainInfos) {
          runInAction(() => {
            this.repoChainInfos = chainInfos;
          });
        }
      }

      {
        const endpoints = await this.endpointsKVStore.get<
          {
            chainId: string;
            rpc?: string;
            rest?: string;
            evmRpc?: string;
          }[]
        >("endpoints");
        if (endpoints) {
          runInAction(() => {
            this.endpoints = endpoints;
          });
        }
      }
    }

    this.retryAuthorityInitialization = false;

    runIfOnlyAppStart("analytics/test-cointypes", async () => {
      const coinTypes = new Map<number, boolean>();
      const chainInfos = this.getChainInfos();
      for (const chainInfo of chainInfos) {
        if (
          chainInfo.bip44.coinType !== 118 &&
          chainInfo.bip44.coinType !== 60
        ) {
          coinTypes.set(chainInfo.bip44.coinType, true);
        }
        for (const alternative of chainInfo.alternativeBIP44s ?? []) {
          if (alternative.coinType !== 118 && alternative.coinType !== 60) {
            coinTypes.set(alternative.coinType, true);
          }
        }
      }
      this.analyticsService.logEventIgnoreError("test-cointypes", {
        coinTypes: Array.from(coinTypes.keys()),
      });
    });
  }

  async setSelectedChain(chainId: string): Promise<void> {
    await this.selectChainWithAck(chainId);
  }

  selectChainWithAck(chainId: string): Promise<NetworkAuthoritySnapshot> {
    return this.networkAuthority.select(chainId);
  }

  selectChainIfCurrentWithAck(
    chainId: string,
    expected: NetworkAuthoritySnapshot,
    guard?: () => void
  ): Promise<NetworkAuthoritySnapshot | null> {
    return this.networkAuthority.selectIfCurrent(chainId, expected, guard);
  }

  /** Uses the authority's existing FIFO/pre-write guard; never nests its queue. */
  selectSignSwitchIfCurrent(
    chainId: string,
    expected: NetworkAuthoritySnapshot,
    ownerGuard: () => void,
    mode: "select" | "compensate",
    ticket?: SignSwitchExpectedTicket
  ): Promise<NetworkAuthoritySnapshot | null> {
    return this.selectChainIfCurrentWithAck(chainId, expected, () => {
      ownerGuard();
      const family = this.resolveRegisteredChainFamily(chainId)?.family;
      if (
        mode === "select"
          ? family !== "cardano"
          : !family || !["cosmos", "evm", "cardano"].includes(family)
      )
        throw Error("Unsupported exact sign switch destination");
      if (mode === "compensate") {
        if (
          this.resolveRegisteredChainFamily(expected.chainId)?.family !==
            "cardano" ||
          !ticket ||
          !this.hasSignSwitchTicket(ticket)
        )
          throw Error("Sign switch ticket changed");
      }
    });
  }

  /** Identity comparison intentionally survives successful compensation away. */
  hasSignSwitchTicket(ticket: SignSwitchExpectedTicket): boolean {
    return (
      this.signSwitchTicket?.interactionId === ticket.draftId &&
      this.signSwitchTicket.chainId === ticket.chainId &&
      this.signSwitchTicket.authorityRevision === ticket.authorityRevision
    );
  }

  withNetworkSnapshot<T>(
    expected: NetworkAuthoritySnapshot,
    operation: () => Promise<T>
  ): Promise<T> {
    return this.networkAuthority.withSnapshot(expected, operation);
  }

  /** Context only: binds the selected Cardano network to one sign interaction. */
  issueSignSwitchTicket(
    interactionId: string,
    chainId: string
  ): Promise<{ ok: true }> {
    return this.networkAuthority.runSerialized(async () => {
      if (this.resolveRegisteredChainFamily(chainId)?.family !== "cardano") {
        throw new Error(
          "Sign switch ticket requires an exact registered Cardano chain"
        );
      }
      this.signSwitchTicket = issueSignSwitchTicket(
        this.networkAuthority.getCommittedSnapshotUnchecked(),
        interactionId,
        chainId,
        (a, b) => a === b
      );
      return { ok: true };
    });
  }

  isSignSwitchTicketValid(
    interactionId: string,
    expectedChainId: string
  ): Promise<boolean> {
    return this.networkAuthority.runSerialized(
      async () =>
        this.resolveRegisteredChainFamily(expectedChainId)?.family ===
          "cardano" &&
        isSignSwitchTicketValid(
          this.signSwitchTicket,
          this.networkAuthority.getCommittedSnapshotUnchecked(),
          interactionId,
          expectedChainId,
          (a, b) => a === b
        )
    );
  }

  clearSignSwitchTicket(interactionId?: string): Promise<{ ok: true }> {
    return this.networkAuthority.runSerialized(async () => {
      if (
        interactionId == null ||
        this.signSwitchTicket?.interactionId === interactionId
      ) {
        this.signSwitchTicket = null;
      }
      return { ok: true };
    });
  }

  getNetworkProjection(): Promise<NetworkProjection> {
    return this.networkAuthority.runSerialized(async () => {
      const selection = this.networkAuthority.getCommittedSnapshotUnchecked();
      const chainInfos = this.getChainInfosWithCoreTypes();
      const modularChainInfos = this.getModularChainInfos();
      if (
        !modularChainInfos.some((info) => info.chainId === selection.chainId)
      ) {
        throw new Error(
          "Network projection selection is not present in chain registry"
        );
      }
      // Registry getters retain nested references; transport callers own their copy.
      return JSON.parse(
        JSON.stringify({
          selection,
          configGeneration: this.configGeneration,
          chainInfos,
          modularChainInfos,
        })
      );
    });
  }

  /** Existing registry/updater integrations may invalidate without a new revision. */
  notifyProjectionInvalidation(): Promise<void> {
    return this.networkAuthority.runSerialized(() =>
      this.networkAuthority.publishProjectionInvalidation()
    );
  }

  private broadcastNetworkSurfacesSync(
    snapshot: NetworkAuthoritySnapshot
  ): void {
    for (const handler of Array.from(this.runtimeObservers))
      handler(snapshot, this.configGeneration);
    const configuration = {
      ...snapshot,
      configGeneration: this.configGeneration,
    };
    notifyNetworkSurfacesSyncListeners(configuration);
    const payload = {
      type: NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
      ...configuration,
    };
    const g = globalThis as {
      browser?: {
        runtime?: { sendMessage?: (message: unknown) => unknown };
        tabs?: {
          query: (query: object) => Promise<{ id?: number }[]>;
          sendMessage: (id: number, message: unknown) => Promise<unknown>;
        };
      };
      chrome?: {
        runtime?: {
          sendMessage?: (message: unknown) => unknown;
          lastError?: unknown;
        };
        tabs?: {
          query: (
            query: object,
            callback: (tabs: { id?: number }[]) => void
          ) => void;
          sendMessage: (
            id: number,
            message: unknown,
            callback: () => void
          ) => void;
        };
      };
    };
    // Extension pages (popup/side panel) receive runtime messages. Content scripts
    // require tabs.sendMessage; these invalidations contain no privileged data.
    try {
      const runtime = g.browser?.runtime ?? g.chrome?.runtime;
      const out = runtime?.sendMessage?.(payload);
      if (out && typeof (out as Promise<unknown>).catch === "function") {
        (out as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      /* Best effort: the durable commit already succeeded. */
    }
    try {
      const tabs = g.browser?.tabs;
      if (tabs) {
        tabs
          .query({})
          .then((entries) =>
            Promise.all(
              entries.map((tab) =>
                tab.id === undefined
                  ? undefined
                  : tabs.sendMessage(tab.id, payload).catch(() => undefined)
              )
            )
          )
          .catch(() => undefined);
      } else if (g.chrome?.tabs) {
        const tabs = g.chrome.tabs;
        tabs.query({}, (entries) => {
          for (const tab of entries) {
            if (tab.id !== undefined) {
              try {
                tabs.sendMessage(tab.id, payload, () => {
                  void g.chrome?.runtime?.lastError;
                });
              } catch {
                /* A tab may have closed since query. */
              }
            }
          }
        });
      }
    } catch {
      /* A context may close during fanout. */
    }
  }

  async getSelectedChain(): Promise<string> {
    return this.networkAuthority.getSelectedChainId();
  }

  /**
   * 이 서비스 자체를 포함한 다른 모든 서비스들이 init된 이후에 실행된다. (message를 받을 수 있는 상태 직전)
   * 모든 서비스가 init이 된 이후에 실행될 추가적인 로직을 여기에 작성할 수 있다.
   */
  async afterInit(): Promise<void> {
    // Retry the full registry initialization outside the authority-only boundary:
    // migration read/write errors must remain fatal to production startup.
    if (this.retryAuthorityInitialization) await this.init();
    try {
      await this.networkAuthority.hydrate();
    } catch (error) {
      throw new NetworkAuthorityInitializationError(error);
    }

    const lastEmbedChainInfos = await this.kvStore.get<
      ChainInfoWithCoreTypes[]
    >("last_embed_chain_infos");

    if (this.afterInitFn) {
      await this.afterInitFn(this, lastEmbedChainInfos ?? []);
    }

    await this.kvStore.set(
      "last_embed_chain_infos",
      toJS(this.embedChainInfos)
    );
  }

  getChainInfos = computedFn(
    (): ChainInfo[] => {
      return this.mergeChainInfosWithDynamics(
        this.embedChainInfos.concat(this.suggestedChainInfos)
      );
    },
    {
      keepAlive: true,
    }
  );

  getChainInfosWithoutEndpoints = computedFn(
    (): ChainInfoWithoutEndpoints[] => {
      return this.mergeChainInfosWithDynamics(
        this.embedChainInfos.concat(this.suggestedChainInfos)
      ).map((chainInfo) => {
        return {
          ...chainInfo,
          rpc: undefined,
          rest: undefined,
          nodeProvider: undefined,
          updateFromRepoDisabled: undefined,
          embedded: undefined,
          evm:
            chainInfo.evm !== undefined
              ? {
                  ...chainInfo.evm,
                  rpc: undefined,
                }
              : undefined,
        };
      });
    },
    {
      keepAlive: true,
    }
  );

  getChainInfoWithoutEndpoints = computedFn(
    (chainId: string): ChainInfoWithoutEndpoints | undefined => {
      return this.getChainInfosWithoutEndpoints().find(
        (chainInfo) => chainInfo.chainId === chainId
      );
    },
    {
      keepAlive: true,
    }
  );

  getChainInfo = computedFn(
    (chainId: string): ChainInfo | undefined => {
      return this.chainInfoMap.get(ChainIdHelper.parse(chainId).identifier);
    },
    {
      keepAlive: true,
    }
  );

  getChainInfoByEVMChainId = computedFn(
    (evmChainId: number): ChainInfo | undefined => {
      return this.getChainInfos().find(
        (chainInfo) => chainInfo.evm && chainInfo.evm.chainId === evmChainId
      );
    },
    {
      keepAlive: true,
    }
  );

  getChainInfoByEVMChainIdOrThrow = computedFn(
    (evmChainId: number): ChainInfo => {
      const chainInfo = this.getChainInfoByEVMChainId(evmChainId);
      if (!chainInfo) {
        throw new Error(`There is no chain info for ${evmChainId}`);
      }
      return chainInfo;
    }
  );

  hasChainInfo(chainId: string): boolean {
    return this.getChainInfo(chainId) != null;
  }

  getChainInfoOrThrow(chainId: string): ChainInfo {
    const chainInfo = this.getChainInfo(chainId);
    if (!chainInfo) {
      throw new Error(`There is no chain info for ${chainId}`);
    }
    return chainInfo;
  }

  getChainInfosWithCoreTypes = computedFn(
    (): ChainInfoWithCoreTypes[] => {
      return this.mergeChainInfosWithDynamics(
        this.embedChainInfos
          .map((chainInfo) => {
            return {
              ...chainInfo,
              embedded: true,
            };
          })
          .concat(
            this.suggestedChainInfos.map((chainInfo) => {
              return {
                ...chainInfo,
                beta: true,
                embedded: false,
              };
            })
          )
      );
    },
    {
      keepAlive: true,
    }
  );

  getChainInfoWithCoreTypes = computedFn(
    (chainId: string): ChainInfoWithCoreTypes | undefined => {
      return this.chainInfoMapWithCoreTypes.get(
        ChainIdHelper.parse(chainId).identifier
      );
    },
    {
      keepAlive: true,
    }
  );

  async tryUpdateChainInfoFromRepo(chainId: string): Promise<boolean> {
    await this.getNetworkProjection();
    const probeGeneration = this.configGeneration;
    const original = this.getChainInfoOrThrow(chainId);
    if ((original as ChainInfoWithCoreTypes).updateFromRepoDisabled)
      return false;
    const chainInfo = await this.fetchFromRepo(
      chainId,
      this.isEvmOnlyChain(chainId)
    );
    return this.networkAuthority.runSerialized(async () => {
      if (!this.hasChainInfo(chainId))
        throw new Error(`${chainId} became unregistered after fetching`);
      if (this.configGeneration !== probeGeneration) return false;
      if (
        ChainIdHelper.parse(chainInfo.chainId).identifier !==
        ChainIdHelper.parse(chainId).identifier
      ) {
        throw new Error("Repository returned a different chain identity");
      }
      if (
        (this.getChainInfoOrThrow(chainId) as ChainInfoWithCoreTypes)
          .updateFromRepoDisabled
      )
        return false;
      const previous = this.getRepoChainInfo(chainId);
      if (
        previous &&
        sortedJsonByKeyStringify(previous) ===
          sortedJsonByKeyStringify(chainInfo)
      )
        return false;
      const next = this.projectionState();
      next.repo = next.repo.filter(
        (entry) =>
          ChainIdHelper.parse(entry.chainId).identifier !==
          ChainIdHelper.parse(chainId).identifier
      );
      next.repo.push(chainInfo);
      await this.repoChainInfoKVStore.set("chainInfos", toJS(next.repo));
      // Existing RPC metadata wins over repo metadata in the merged registry.
      const canonical =
        this.getUpdatedChainInfo(chainId)?.chainId ?? chainInfo.chainId;
      await this.commitProjectionState(next, canonical);
      return true;
    });
  }

  protected async fetchFromRepo(
    chainId: string,
    isEvmOnlyChain: boolean
  ): Promise<ChainInfo> {
    const chainIdentifier = ChainIdHelper.parse(chainId).identifier;

    const res = await simpleFetch<
      (Omit<ChainInfo, "rest"> & { websocket: string }) | ChainInfo
    >(
      this.communityChainInfoRepo.alternativeURL
        ? this.communityChainInfoRepo.alternativeURL
            .replace("{chain_identifier}", chainIdentifier)
            .replace("/cosmos/", isEvmOnlyChain ? "/evm/" : "/cosmos/")
        : `https://raw.githubusercontent.com/${
            this.communityChainInfoRepo.organizationName
          }/${this.communityChainInfoRepo.repoName}/${
            this.communityChainInfoRepo.branchName
          }/${isEvmOnlyChain ? "evm" : "cosmos"}/${chainIdentifier}.json`
    );
    const chainInfo: ChainInfo =
      "rest" in res.data && !isEvmOnlyChain
        ? res.data
        : {
            ...res.data,
            bech32Config: Bech32Address.defaultBech32Config("fetch"),
            rest: res.data.rpc,
            evm: {
              chainId: parseInt(res.data.chainId.replace("eip155:", ""), 10),
              rpc: res.data.rpc,
              ...("websocket" in res.data && { websocket: res.data.websocket }),
            },
            features: ["eth-address-gen", "eth-key-sign"].concat(
              res.data.features ?? []
            ),
            isTestnet: res.data.isTestnet,
          };

    const fetchedChainIdentifier = ChainIdHelper.parse(
      chainInfo.chainId
    ).identifier;
    if (chainIdentifier !== fetchedChainIdentifier) {
      throw new Error(
        `The chainId is not valid.(${chainId} -> ${fetchedChainIdentifier})`
      );
    }

    return await validateBasicChainInfoType(chainInfo);
  }

  async tryUpdateChainInfoFromRpcOrRest(chainId: string): Promise<boolean> {
    await this.getNetworkProjection();
    const probeGeneration = this.configGeneration;
    if (!this.hasChainInfo(chainId)) {
      throw new Error(`${chainId} is not registered`);
    }

    const chainIdentifier = ChainIdHelper.parse(chainId).identifier;

    const chainInfo = this.getChainInfoOrThrow(chainId);

    if (this.isEvmOnlyChain(chainInfo.chainId)) {
      // TODO: evm 체인에서의 chain info 업데이트 로직에 대해서는 나중에 구현한다.
      return false;
    }

    if ((chainInfo as ChainInfoWithCoreTypes).updateFromRepoDisabled) {
      return false;
    }

    const statusResponse = await simpleFetch<
      | {
          result: {
            node_info: {
              network: string;
            };
          };
        }
      | {
          node_info: {
            network: string;
          };
        }
    >(chainInfo.rpc, "/status");

    const statusResult = (() => {
      if ("result" in statusResponse.data) {
        return statusResponse.data.result;
      }
      return statusResponse.data;
    })();
    const chainIdFromRPC = statusResult.node_info.network;
    if (ChainIdHelper.parse(chainIdFromRPC).identifier !== chainIdentifier) {
      throw new Error(
        `Chain id is different from rpc: (expected: ${chainId}, actual: ${chainIdFromRPC})`
      );
    }
    // All probes finish outside the FIFO. A partial probe must never commit.
    const toUpdateFeatures = await checkChainFeatures(chainInfo);
    return this.networkAuthority.runSerialized(async () => {
      const current = this.getChainInfo(chainId);
      if (!current)
        throw new Error(`${chainId} became unregistered after fetching`);
      // An endpoint/config update during the probe makes this observation stale.
      if (
        this.configGeneration !== probeGeneration ||
        current.rpc !== chainInfo.rpc ||
        current.rest !== chainInfo.rest ||
        current.chainId !== chainInfo.chainId ||
        (current as ChainInfoWithCoreTypes).updateFromRepoDisabled
      )
        return false;
      const features = [
        ...new Set([...(current.features ?? []), ...toUpdateFeatures]),
      ];
      if (
        current.chainId === chainIdFromRPC &&
        sortedJsonByKeyStringify(features) ===
          sortedJsonByKeyStringify(current.features ?? [])
      )
        return false;
      const next = this.projectionState();
      next.updated = next.updated.filter(
        (entry) =>
          ChainIdHelper.parse(entry.chainId).identifier !== chainIdentifier
      );
      next.updated.push({ chainId: chainIdFromRPC, features });
      await this.updatedChainInfoKVStore.set("chainInfos", toJS(next.updated));
      await this.commitProjectionState(next, chainIdFromRPC);
      return true;
    });
  }

  @action
  protected setUpdatedChainInfo(
    chainId: string,
    chainInfo: Partial<Pick<UpdatedChainInfo, "chainId" | "features">>
  ): void {
    if (!this.hasChainInfo(chainId)) {
      throw new Error(`${chainId} is not registered`);
    }

    const chainIdentifier = ChainIdHelper.parse(chainId).identifier;
    const i = this.updatedChainInfos.findIndex(
      (c) => ChainIdHelper.parse(c.chainId).identifier === chainIdentifier
    );
    if (i >= 0) {
      const prev = this.updatedChainInfos[i];
      const newChainInfos = this.updatedChainInfos.slice();
      newChainInfos[i] = {
        ...prev,
        ...chainInfo,
      };

      this.updatedChainInfos = newChainInfos;
    } else {
      const original = this.getChainInfoOrThrow(chainId);
      const newChainInfos = this.updatedChainInfos.slice();
      newChainInfos.push({
        chainId: chainInfo.chainId || original.chainId,
        features: chainInfo.features || original.features,
      });

      this.updatedChainInfos = newChainInfos;
    }
  }

  async needSuggestChainInfoInteraction(origin: string): Promise<boolean> {
    return !this.suggestChainPrivilegedOrigins.includes(origin);
  }

  async suggestChainInfo(
    env: Env,
    chainInfo: ChainInfo,
    origin: string
  ): Promise<void> {
    const updateFromRepoDisabled = (chainInfo as ChainInfoWithSuggestedOptions)
      .updateFromRepoDisabled;

    chainInfo = await validateBasicChainInfoType(chainInfo);

    const onApprove = async (
      receivedChainInfo: ChainInfoWithSuggestedOptions,
      handlerOptions?: Record<string, any>
    ) => {
      // approve 이후에 이미 등록되어있으면 아무것도 하지 않는다...
      if (this.hasChainInfo(receivedChainInfo.chainId)) {
        return;
      }

      const validChainInfo = {
        ...(await validateBasicChainInfoType(receivedChainInfo)),
        beta: chainInfo.beta,
        updateFromRepoDisabled:
          updateFromRepoDisabled ?? receivedChainInfo.updateFromRepoDisabled,
      };

      if (validChainInfo.updateFromRepoDisabled) {
        console.log(
          `Chain ${validChainInfo.chainName}(${validChainInfo.chainId}) added with updateFromRepoDisabled`
        );
      } else {
        console.log(
          `Chain ${validChainInfo.chainName}(${validChainInfo.chainId}) added`
        );
      }

      await this.addSuggestedChainInfo(validChainInfo, handlerOptions);
    };

    // If the message is internal message or the origin is in the privileged origins, approve it immediately.
    if (
      env.isInternalMsg ||
      this.suggestChainPrivilegedOrigins.includes(origin)
    ) {
      let chainInfoToApprove: ChainInfoWithSuggestedOptions = {
        ...chainInfo,
        updateFromRepoDisabled,
      };

      if (!updateFromRepoDisabled) {
        try {
          const isEvmOnlyChain =
            chainInfo.evm !== undefined &&
            chainInfo.chainId.split(":")[0] === "eip155";
          chainInfoToApprove = {
            ...(await this.fetchFromRepo(chainInfo.chainId, isEvmOnlyChain)),
            updateFromRepoDisabled,
          };
        } catch (e) {
          console.log(e);
        }
      }

      await onApprove(chainInfoToApprove, {
        isInternalMsg: env.isInternalMsg,
      });
    } else {
      const expected = await this.networkAuthority.getSnapshot();
      await this.interactionService.waitApproveV2(
        env,
        "/suggest-chain",
        SuggestChainInfoMsg.type(),
        {
          chainInfo,
          origin,
        },
        async (receivedChainInfo: ChainInfoWithSuggestedOptions) => {
          const response = await validateBasicChainInfoType(receivedChainInfo);
          const sameIdentity = (candidate: ChainInfo) => {
            const isCardano = chainInfo.features?.includes("cardano") === true;
            if (
              (candidate.features?.includes("cardano") === true) !==
                isCardano ||
              candidate.evm?.chainId !== chainInfo.evm?.chainId
            ) {
              return false;
            }
            return (
              candidate.chainId === chainInfo.chainId ||
              (!isCardano &&
                !chainInfo.chainId.startsWith("eip155:") &&
                !candidate.chainId.startsWith("eip155:") &&
                !(
                  updateFromRepoDisabled ??
                  receivedChainInfo.updateFromRepoDisabled
                ) &&
                ChainIdHelper.parse(candidate.chainId).identifier ===
                  ChainIdHelper.parse(chainInfo.chainId).identifier)
            );
          };
          if (!sameIdentity(response)) {
            throw new Error(
              "Approved network does not match the requested network"
            );
          }

          await onApprove(receivedChainInfo);
          const committed = this.getChainInfoOrThrow(response.chainId);
          if (!sameIdentity(committed)) {
            throw new Error(
              "Committed network does not match the requested network"
            );
          }

          // Registry approval is independent of selection. A newer authority
          // revision makes this optional switch a no-op.
          await this.selectChainIfCurrentWithAck(
            committed.chainId,
            expected,
            () => {
              const current = this.getChainInfoOrThrow(committed.chainId);
              if (
                current.chainId !== committed.chainId ||
                !sameIdentity(current)
              ) {
                throw new Error("Approved network changed before selection");
              }
            }
          );
        }
      );
    }
  }

  /** Registry add commit executed under the authority command queue. */
  protected async commitRegistryAddChain(
    chainInfo: ChainInfoWithSuggestedOptions
  ): Promise<void> {
    if (this.hasModularChainInfo(chainInfo.chainId)) {
      throw new Error(`There is already chain info for ${chainInfo.chainId}`);
    }
    const next = this.projectionState();
    next.suggested.push(chainInfo);
    await this.suggestedChainInfoKVStore.set(
      "chainInfos",
      toJS(next.suggested)
    );
    await this.commitProjectionState(next, undefined, false);
  }

  /** Removal commits the clean projection before retryable legacy-store cleanup. */
  protected async commitRegistryRemoveChain(chainId: string): Promise<void> {
    const identifier = ChainIdHelper.parse(chainId).identifier;
    const removed = this.suggestedChainInfos.find(
      (entry) => ChainIdHelper.parse(entry.chainId).identifier === identifier
    );
    if (!removed) throw new Error(`There is no chain info for ${chainId}`);
    const notification = this.mergeChainInfosWithDynamics([removed])[0];
    const next = this.projectionState();
    next.suggested = next.suggested.filter(
      (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
    );
    next.repo = next.repo.filter(
      (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
    );
    next.updated = next.updated.filter(
      (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
    );
    next.endpoints = next.endpoints.filter(
      (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
    );
    await this.suggestedChainInfoKVStore.set(
      "chainInfos",
      toJS(next.suggested)
    );
    await this.commitProjectionState(next, undefined, false);
    this.onChainRemoved(notification);
  }

  /** Advisory mirrors are never recovery authority. Safe to retry after restart. */
  retryProjectionCleanup(): Promise<{
    committed: true;
    cleanupPending: boolean;
  }> {
    return this.networkAuthority.runSerialized(() =>
      this.retryProjectionCleanupUnlocked()
    );
  }

  private async retryProjectionCleanupUnlocked(): Promise<{
    committed: true;
    cleanupPending: boolean;
  }> {
    const results = await Promise.allSettled([
      this.endpointsKVStore.set("endpoints", toJS(this.endpoints)),
      this.repoChainInfoKVStore.set("chainInfos", toJS(this.repoChainInfos)),
      this.updatedChainInfoKVStore.set(
        "chainInfos",
        toJS(this.updatedChainInfos)
      ),
    ]);
    return {
      committed: true,
      cleanupPending: results.some((result) => result.status === "rejected"),
    };
  }

  async addSuggestedChainInfo(
    chainInfo: ChainInfoWithSuggestedOptions,
    handlerOptions?: Record<string, any>,
    // Used for migration
    notInvokeHandlers?: boolean
  ): Promise<void> {
    await this.networkAuthority.commitAddChain(chainInfo);

    if (!notInvokeHandlers) {
      const updated = this.mergeChainInfosWithDynamics([chainInfo])[0];

      for (const handler of this.onChainSuggestedHandlers) {
        try {
          await handler(updated, handlerOptions);
        } catch (e) {
          console.error(e);
        }
      }
    }
  }

  async removeSuggestedChainInfo(
    chainId: string
  ): Promise<{ committed: true; cleanupPending: boolean }> {
    await this.networkAuthority.commitRemoveChain(chainId);
    return this.retryProjectionCleanup();
  }

  clearAllSuggestedChainInfos(): Promise<void> {
    return this.networkAuthority.runSerialized(async () => {
      const selected = this.networkAuthority.getCommittedSnapshotUnchecked();
      const chainInfos = this.suggestedChainInfos.slice();
      if (
        chainInfos.some(
          (info) =>
            ChainIdHelper.parse(info.chainId).identifier ===
            ChainIdHelper.parse(selected.chainId).identifier
        )
      ) {
        throw new Error("Cannot remove the selected chain");
      }
      // Hold the same FIFO throughout validation and removal; do not reenqueue.
      for (const chainInfo of chainInfos) {
        await this.commitRegistryRemoveChain(chainInfo.chainId);
        await this.networkAuthority.publishProjectionInvalidation();
      }
      await this.retryProjectionCleanupUnlocked();
    });
  }

  @computed({
    keepAlive: true,
  })
  protected get chainInfoMap(): Map<string, ChainInfo> {
    const map: Map<string, ChainInfo> = new Map();
    for (const chainInfo of this.getChainInfos()) {
      map.set(ChainIdHelper.parse(chainInfo.chainId).identifier, chainInfo);
    }
    return map;
  }

  @computed({
    keepAlive: true,
  })
  protected get chainInfoMapWithCoreTypes(): Map<
    string,
    ChainInfoWithCoreTypes
  > {
    const map: Map<string, ChainInfoWithCoreTypes> = new Map();
    for (const chainInfo of this.getChainInfosWithCoreTypes()) {
      map.set(ChainIdHelper.parse(chainInfo.chainId).identifier, chainInfo);
    }
    return map;
  }

  @computed({
    keepAlive: true,
  })
  protected get updatedChainInfoMap(): Map<string, UpdatedChainInfo> {
    const map: Map<string, UpdatedChainInfo> = new Map();
    for (const chainInfo of this.updatedChainInfos) {
      map.set(ChainIdHelper.parse(chainInfo.chainId).identifier, chainInfo);
    }
    return map;
  }

  protected getUpdatedChainInfo(chainId: string): UpdatedChainInfo | undefined {
    return this.updatedChainInfoMap.get(
      ChainIdHelper.parse(chainId).identifier
    );
  }

  @computed({
    keepAlive: true,
  })
  protected get repoChainInfoMap(): Map<string, ChainInfo> {
    const map: Map<string, ChainInfo> = new Map();
    for (const chainInfo of this.repoChainInfos) {
      map.set(ChainIdHelper.parse(chainInfo.chainId).identifier, chainInfo);
    }
    return map;
  }

  protected getRepoChainInfo(chainId: string): ChainInfo | undefined {
    return this.repoChainInfoMap.get(ChainIdHelper.parse(chainId).identifier);
  }

  setEndpoint(
    chainId: string,
    endpoint: { rpc?: string; rest?: string; evmRpc?: string }
  ): Promise<void> {
    return this.networkAuthority.runSerialized(async () => {
      if (!this.hasModularChainInfo(chainId))
        throw new Error(`${chainId} is not registered`);
      const trim = { ...endpoint };
      if (!trim.rpc) delete trim.rpc;
      if (!trim.rest) delete trim.rest;
      if (!trim.evmRpc) delete trim.evmRpc;
      const identifier = ChainIdHelper.parse(chainId).identifier;
      const next = this.endpoints.filter(
        (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
      );
      next.push({ chainId, ...trim });
      await this.commitEndpoints(next);
    });
  }

  clearEndpoint(chainId: string): Promise<void> {
    return this.networkAuthority.runSerialized(async () => {
      const identifier = ChainIdHelper.parse(chainId).identifier;
      const next = this.endpoints.filter(
        (entry) => ChainIdHelper.parse(entry.chainId).identifier !== identifier
      );
      if (next.length !== this.endpoints.length)
        await this.commitEndpoints(next);
    });
  }

  clearAllEndpoints(): Promise<void> {
    return this.networkAuthority.runSerialized(() => this.commitEndpoints([]));
  }

  /** Caller holds the authority FIFO; never enqueue recursively from here. */
  private async commitEndpoints(
    next: ChainsService["endpoints"]
  ): Promise<void> {
    if (
      sortedJsonByKeyStringify(next) ===
      sortedJsonByKeyStringify(this.endpoints)
    )
      return;
    await this.endpointsKVStore.set("endpoints", toJS(next));
    await this.commitProjectionState({
      ...this.projectionState(),
      endpoints: next,
    });
  }

  private projectionState(): ProjectionState {
    return {
      version: 1,
      configGeneration: this.configGeneration,
      suggested: this.suggestedChainInfos.slice(),
      repo: this.repoChainInfos.slice(),
      updated: this.updatedChainInfos.slice(),
      endpoints: this.endpoints.slice(),
    };
  }

  private restoreProjection(stored: DurableProjection | undefined): void {
    if (!stored || !Object.prototype.hasOwnProperty.call(stored, "projection"))
      return;
    const state = stored.projection;
    if (
      !state ||
      state.version !== 1 ||
      !Number.isSafeInteger(state.configGeneration) ||
      state.configGeneration < 0 ||
      !Array.isArray(state.suggested) ||
      !Array.isArray(state.repo) ||
      !Array.isArray(state.updated) ||
      !Array.isArray(state.endpoints)
    ) {
      throw new Error("Invalid durable network projection");
    }
    for (const entries of [
      state.suggested,
      state.repo,
      state.updated,
      state.endpoints,
    ]) {
      if (
        entries.some(
          (entry) =>
            !entry || typeof entry.chainId !== "string" || !entry.chainId
        )
      ) {
        throw new Error("Invalid durable network projection chain");
      }
      const ids = entries.map(
        (entry) => ChainIdHelper.parse(entry.chainId).identifier
      );
      if (new Set(ids).size !== ids.length)
        throw new Error("Duplicate durable network projection identity");
    }
    for (const info of [...state.suggested, ...state.repo]) {
      if (
        typeof info.chainName !== "string" ||
        typeof info.rpc !== "string" ||
        typeof info.rest !== "string" ||
        !info.bip44 ||
        !Number.isSafeInteger(info.bip44.coinType) ||
        !Array.isArray(info.currencies) ||
        !Array.isArray(info.feeCurrencies) ||
        (info.stakeCurrency !== undefined &&
          CurrencySchema.validate(info.stakeCurrency).error !== undefined) ||
        (info.features !== undefined &&
          (!Array.isArray(info.features) ||
            info.features.some((value) => typeof value !== "string")))
      ) {
        throw new Error("Invalid durable network projection metadata");
      }
    }
    if (
      state.endpoints.some((entry) =>
        [entry.rpc, entry.rest, entry.evmRpc].some(
          (value) => value !== undefined && typeof value !== "string"
        )
      ) ||
      state.updated.some(
        (entry) =>
          entry.features !== undefined &&
          (!Array.isArray(entry.features) ||
            entry.features.some((value) => typeof value !== "string"))
      )
    ) {
      throw new Error("Invalid durable network projection configuration");
    }
    this.applyProjectionState(state);
    this.projectionRestored = true;
  }

  private applyProjectionState(state: ProjectionState): void {
    runInAction(() => {
      this.suggestedChainInfos = state.suggested;
      this.repoChainInfos = state.repo;
      this.updatedChainInfos = state.updated;
      this.endpoints = state.endpoints;
      this.configGeneration = state.configGeneration;
    });
  }

  private saveProjection(
    selection: NetworkAuthoritySnapshot,
    projection: ProjectionState
  ): Promise<void> {
    return this.kvStore.set(
      NetworkAuthority.SNAPSHOT_KV_KEY,
      toJS({ ...selection, projection })
    );
  }

  /** Caller holds authority FIFO. Staging-store writes cannot expose new state. */
  private async commitProjectionState(
    next: ProjectionState,
    canonical?: string,
    publish = true
  ): Promise<void> {
    if (this.configGeneration >= Number.MAX_SAFE_INTEGER)
      throw new Error("Network config generation overflow");
    next.configGeneration = this.configGeneration + 1;
    if (!publish) {
      await this.saveProjection(
        this.networkAuthority.getCommittedSnapshotUnchecked(),
        next
      );
      this.applyProjectionState(next);
      return;
    }
    await this.networkAuthority.commitProjectionMutationUnchecked(
      canonical,
      (selection) => this.saveProjection(selection, next),
      () => this.applyProjectionState(next)
    );
  }

  getOriginalEndpoint = computedFn(
    (
      chainId: string
    ): {
      rpc: string;
      rest?: string;
      evmRpc?: string;
    } => {
      const identifier = ChainIdHelper.parse(chainId).identifier;
      const originalChainInfos = this.embedChainInfos.concat(
        this.suggestedChainInfos
      );
      const starknetChainInfos = this.modularChainInfos.reduce((acc, cur) => {
        if ("starknet" in cur) {
          acc.push(cur.starknet);
        }
        return acc;
      }, [] as StarknetChainInfo[]);
      const chainInfo =
        originalChainInfos.find(
          (c) => ChainIdHelper.parse(c.chainId).identifier === identifier
        ) ||
        starknetChainInfos.find(
          (c) => ChainIdHelper.parse(c.chainId).identifier === identifier
        );
      if (chainInfo) {
        return {
          rpc: chainInfo.rpc,
          ...("rest" in chainInfo && { rest: chainInfo.rest }),
          ...("evm" in chainInfo &&
            chainInfo.evm != null && { evmRpc: chainInfo.evm.rpc }),
        };
      }

      throw new Error(`Unknown chain: ${chainId}`);
    },
    {
      keepAlive: true,
    }
  );

  protected getEndpoint(chainId: string):
    | {
        chainId: string;
        rpc?: string;
        rest?: string;
        evmRpc?: string;
      }
    | undefined {
    return this.endpointMap.get(ChainIdHelper.parse(chainId).identifier);
  }

  @computed({
    keepAlive: true,
  })
  protected get endpointMap(): Map<
    string,
    {
      chainId: string;
      rpc?: string;
      rest?: string;
      evmRpc?: string;
    }
  > {
    const map: Map<
      string,
      {
        chainId: string;
        rpc?: string;
        rest?: string;
        evmRpc?: string;
      }
    > = new Map();
    for (const endpoint of this.endpoints) {
      map.set(ChainIdHelper.parse(endpoint.chainId).identifier, endpoint);
    }
    return map;
  }

  protected mergeChainInfosWithDynamics<C extends ChainInfo>(
    chainInfos: C[]
  ): C[] {
    return chainInfos.map((chainInfo) => {
      let newChainInfo = {
        ...chainInfo,
      };

      if (!(chainInfo as ChainInfoWithCoreTypes).updateFromRepoDisabled) {
        const repoChainInfo = this.getRepoChainInfo(chainInfo.chainId);
        if (repoChainInfo) {
          newChainInfo = {
            ...newChainInfo,
            ...repoChainInfo,
            // stakeCurrency는 nullable하며 repo로부터 업데이트 되었을때
            // repo에서 stakeCurrency가 없다면 명시적으로 지워져야한다.
            stakeCurrency: repoChainInfo.stakeCurrency
              ? repoChainInfo.stakeCurrency
              : undefined,
            walletUrlForStaking:
              repoChainInfo.walletUrlForStaking ||
              newChainInfo.walletUrlForStaking,
            features: [
              ...new Set([
                ...(repoChainInfo.features ?? []),
                ...(newChainInfo.features ?? []),
              ]),
            ],
            beta: newChainInfo.beta,
          };
        }
      }

      const updatedChainInfo = this.getUpdatedChainInfo(chainInfo.chainId);
      if (updatedChainInfo) {
        newChainInfo = {
          ...newChainInfo,
          chainId: updatedChainInfo.chainId,
          features: [
            ...new Set([
              ...(updatedChainInfo.features ?? []),
              ...(newChainInfo.features ?? []),
            ]),
          ],
        };
      }

      const endpoint = this.getEndpoint(chainInfo.chainId);
      if (endpoint) {
        newChainInfo = {
          ...newChainInfo,
          rpc: endpoint.rpc || newChainInfo.rpc,
          rest: endpoint.rest || newChainInfo.rest,
          ...(endpoint.evmRpc &&
            newChainInfo.evm && {
              evm: {
                ...newChainInfo.evm,
                rpc: endpoint.evmRpc,
              },
            }),
        };
      }

      // Reduce the confusion from different coin type on ecosystem.
      // Unite coin type for all chain to 118 with allowing alternatives.
      // (If coin type is 60, it is probably to be compatible with metamask. So, in this case, do nothing.)
      if (
        newChainInfo.bip44.coinType !== 118 &&
        newChainInfo.bip44.coinType !== 60
      ) {
        newChainInfo = {
          ...newChainInfo,
          alternativeBIP44s: (() => {
            let res = newChainInfo.alternativeBIP44s ?? [];

            if (res.find((c) => c.coinType === 118)) {
              return res;
            }

            res = [...res, { coinType: 118 }];

            return res;
          })(),
        };
      }

      let features = [...(newChainInfo.features ?? [])];
      if (features.includes("evm-feemarket")) {
        // evm-feemarket and feemarket is incompatible.
        features = features.filter((f) => f !== "feemarket");
      }

      newChainInfo = {
        ...newChainInfo,
        currencies: newChainInfo.currencies.map((currency) => {
          // Normalize coinMinimalDenom for all currencies.
          const coinMinimalDenom = DenomHelper.normalizeDenom(
            currency.coinMinimalDenom
          );

          return {
            ...currency,
            coinMinimalDenom,
          };
        }),
        feeCurrencies: newChainInfo.feeCurrencies.map((feeCurrency) => {
          // Normalize coinMinimalDenom for all currencies.
          const coinMinimalDenom = DenomHelper.normalizeDenom(
            feeCurrency.coinMinimalDenom
          );

          return {
            ...feeCurrency,
            coinMinimalDenom,
          };
        }),
        features,
      };
      return newChainInfo;
    });
  }

  protected mergeModularChainInfosWithDynamics(
    modularChainInfos: ModularChainInfo[]
  ): ModularChainInfo[] {
    return modularChainInfos.map((modularChainInfo) => {
      if (this.hasChainInfo(modularChainInfo.chainId)) {
        const cosmos = this.getChainInfoOrThrow(modularChainInfo.chainId);
        return {
          chainId: cosmos.chainId,
          chainName: cosmos.chainName,
          chainSymbolImageUrl: cosmos.chainSymbolImageUrl,
          isTestnet: cosmos.isTestnet,
          cosmos: this.mergeChainInfosWithDynamics([cosmos])[0],
        };
      }

      if ("starknet" in modularChainInfo) {
        const endpoint = this.getEndpoint(modularChainInfo.chainId);
        return {
          ...modularChainInfo,
          starknet: {
            ...modularChainInfo.starknet,
            rpc: endpoint?.rpc || modularChainInfo.starknet.rpc,
          },
        };
      }

      // TODO: 나머지 모듈러 체인 정보들에 대해서도 적용하기
      return modularChainInfo;
    });
  }

  @action
  onChainRemoved(chainInfo: ChainInfo): void {
    for (const handler of this.onChainRemovedHandlers) {
      try {
        handler(chainInfo);
      } catch (error) {
        console.warn("Chain removal observer failed after commit", error);
      }
    }
  }

  addChainRemovedHandler(handler: ChainRemovedHandler) {
    this.onChainRemovedHandlers.push(handler);
  }

  addChainSuggestedHandler(handler: ChainRemovedHandler) {
    this.onChainSuggestedHandlers.push(handler);
  }

  isEvmChain(chainId: string): boolean {
    const chainInfo = this.getChainInfoOrThrow(chainId);
    return chainInfo.evm !== undefined;
  }

  isEvmOnlyChain(chainId: string): boolean {
    return this.isEvmChain(chainId) && chainId.split(":")[0] === "eip155";
  }

  getEVMInfoOrThrow(chainId: string): EVMInfo {
    const chainInfo = this.getChainInfoOrThrow(chainId);
    if (chainInfo.evm === undefined) {
      throw new Error(`There is no EVM info for ${chainId}`);
    }

    return chainInfo.evm;
  }

  getModularChainInfos = computedFn(
    (): ModularChainInfo[] => {
      return this.mergeModularChainInfosWithDynamics(
        this.modularChainInfos.slice()
      ).concat(
        this.mergeChainInfosWithDynamics(this.suggestedChainInfos).map(
          (chainInfo) => {
            return {
              chainId: chainInfo.chainId,
              chainName: chainInfo.chainName,
              chainSymbolImageUrl: chainInfo.chainSymbolImageUrl,
              cosmos: chainInfo,
            };
          }
        )
      );
    },
    {
      keepAlive: true,
    }
  );

  /** Family dispatch uses exact current registry metadata, independent of selection. */
  resolveRegisteredChainFamily(
    chainId: string
  ): RegisteredChainFamily | undefined {
    return resolveRegisteredChainFamily(chainId, this.getModularChainInfos());
  }

  hasModularChainInfo = computedFn((chainId: string): boolean => {
    return this.getModularChainInfos().some(
      (modularChainInfo) =>
        ChainIdHelper.parse(modularChainInfo.chainId).identifier ===
        ChainIdHelper.parse(chainId).identifier
    );
  });

  getModularChainInfo = computedFn(
    (chainId: string): ModularChainInfo | undefined => {
      return this.getModularChainInfos().find(
        (modularChainInfo) =>
          ChainIdHelper.parse(modularChainInfo.chainId).identifier ===
          ChainIdHelper.parse(chainId).identifier
      );
    }
  );

  getModularChainInfoWithLinkedChainKey = computedFn(
    (chainId: string): ModularChainInfo[] => {
      const res: ModularChainInfo[] = [];

      let linkedChainKey: string | undefined;
      if (this.hasModularChainInfo(chainId)) {
        const modularChainInfo = this.getModularChainInfoOrThrow(chainId);
        if ("linkedChainKey" in modularChainInfo) {
          linkedChainKey = modularChainInfo.linkedChainKey;
        }
        res.push(modularChainInfo);
      }

      if (linkedChainKey) {
        const chainIdentifier = ChainIdHelper.parse(chainId).identifier;
        for (const modularChainInfo of this.modularChainInfos) {
          if (
            ChainIdHelper.parse(modularChainInfo.chainId).identifier !==
              chainIdentifier &&
            "linkedChainKey" in modularChainInfo &&
            modularChainInfo.linkedChainKey === linkedChainKey
          ) {
            res.push(modularChainInfo);
          }
        }
      }

      return res;
    }
  );

  getModularChainInfoOrThrow(chainId: string): ModularChainInfo {
    const modularChainInfo = this.getModularChainInfo(chainId);
    if (!modularChainInfo) {
      throw new Error(`There is no modular chain info for ${chainId}`);
    }

    return modularChainInfo;
  }

  hasStarknetChainInfo(chainId: string): boolean {
    const modularChainInfo = this.getModularChainInfo(chainId);
    if (!modularChainInfo) {
      return false;
    }
    return "starknet" in modularChainInfo;
  }

  getStarknetChainInfo(chainId: string): StarknetChainInfo | undefined {
    const modularChainInfo = this.getModularChainInfo(chainId);
    if (!modularChainInfo) {
      return undefined;
    }
    if ("starknet" in modularChainInfo) {
      return modularChainInfo.starknet;
    }
  }

  getStarknetChainInfoOrThrow(chainId: string): StarknetChainInfo {
    const starknetChainInfo = this.getStarknetChainInfo(chainId);
    if (!starknetChainInfo) {
      throw new Error(`There is no starknet chain info for ${chainId}`);
    }

    return starknetChainInfo;
  }

  getBitcoinChainInfo(chainId: string): BitcoinChainInfo | undefined {
    const modularChainInfos = this.getModularChainInfos();

    const directMatch = modularChainInfos.find(
      (info) => info.chainId === chainId
    );
    if (directMatch && "bitcoin" in directMatch) {
      return directMatch.bitcoin;
    }

    const baseChainMatch = modularChainInfos.find(
      (info) => "bitcoin" in info && info.bitcoin.chainId === chainId
    );
    if (baseChainMatch && "bitcoin" in baseChainMatch) {
      return baseChainMatch.bitcoin;
    }
  }

  getBitcoinChainInfoOrThrow(chainId: string): BitcoinChainInfo {
    const bitcoinChainInfo = this.getBitcoinChainInfo(chainId);
    if (!bitcoinChainInfo) {
      throw new Error(`There is no bitcoin chain info for ${chainId}`);
    }

    return bitcoinChainInfo;
  }

  /**
   * 여러 주소 체계가 존재하는 체인의 경우, chainId에서 주소 체계를 제외한 공통된 부분을 사용하여 하나의 체인으로 취급해야 한다.
   * 예를 들어, Bitcoin의 경우 `bip122:123456:taproot`와 `bip122:123456:native-segwit`를 사용해
   * 각 주소 체계를 구분하고 있지만, 공통된 `bip122:123456`을 사용하여 하나의 체인으로 취급되어야 한다.
   * TODO: 비트 코인 외에도 여러 주소 체계가 존재하는 체인이 추가될 경우, 이 메서드의 부분적인 수정이 필요하다.
   */
  getBaseChainId(chainId: string): string | undefined {
    chainId = ChainIdHelper.parse(chainId).identifier;

    const modularChainInfos = this.getModularChainInfos();

    const directMatch = modularChainInfos.find(
      (info) => ChainIdHelper.parse(info.chainId).identifier === chainId
    );
    if (directMatch) {
      if ("bitcoin" in directMatch) {
        return directMatch.bitcoin.chainId;
      }
      return chainId;
    }

    const baseChainMatch = modularChainInfos.find(
      (info) => "bitcoin" in info && info.bitcoin.chainId === chainId
    );
    if (baseChainMatch) {
      return chainId;
    }

    return undefined;
  }

  getBaseChainIdOrThrow(chainId: string): string {
    const baseChainId = this.getBaseChainId(chainId);
    if (!baseChainId) {
      throw new Error(`There is no modular chain info for ${chainId}`);
    }

    return baseChainId;
  }

  async selectRegisteredChainIfCurrent(
    chainId: string,
    expected: NetworkAuthoritySnapshot
  ): Promise<NetworkAuthoritySnapshot> {
    const selected = await this.selectChainIfCurrentWithAck(
      chainId,
      expected,
      () => {
        if (!this.resolveRegisteredChainFamily(chainId)) {
          throw new Error(`There is no registered chain info for ${chainId}`);
        }
      }
    );
    if (!selected) throw new Error("Network selection was superseded");
    return selected;
  }

  async switchChainByChainId(
    env: Env,
    chainId: string,
    origin: string,
    permissionService: PermissionService
  ): Promise<void> {
    if (!this.resolveRegisteredChainFamily(chainId)) {
      throw new Error(`There is no registered chain info for ${chainId}`);
    }
    const expected = await this.networkAuthority.getSnapshot();
    await this.interactionService.waitApproveV2(
      env,
      "/switch-chain-by-chainid",
      SwitchNetworkByChainIdMsg.type(),
      { chainId, origin },
      async (approved: unknown) => {
        if (approved !== chainId) {
          throw new Error(
            `Approved chain ${String(
              approved
            )} does not match requested ${chainId}`
          );
        }
        await this.selectRegisteredChainIfCurrent(chainId, expected);
        await permissionService.addPermission(
          [chainId],
          getBasicAccessPermissionType(),
          [origin]
        );
      }
    );
  }
}
