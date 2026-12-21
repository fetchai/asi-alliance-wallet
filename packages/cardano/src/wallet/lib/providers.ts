import {
  transactionAuthorizationDenied,
  type CardanoTransactionVerifiers,
} from "../../transaction-authorization";
/** Blockfrost providers for wallet operations. */

import { Logger } from "ts-log";
import {
  Cardano,
  Serialization,
  AssetProvider,
  ChainHistoryProvider,
  DRepProvider,
  NetworkInfoProvider,
  RewardAccountInfoProvider,
  RewardsProvider,
  StakePoolProvider,
  TxSubmitProvider,
  UtxoProvider,
} from "@cardano-sdk/core";

import {
  BlockfrostClient,
  BlockfrostClientConfig,
  BlockfrostAssetProvider,
  BlockfrostChainHistoryProvider,
  BlockfrostNetworkInfoProvider,
  BlockfrostRewardAccountInfoProvider,
  BlockfrostRewardsProvider,
  BlockfrostTxSubmitProvider,
  BlockfrostUtxoProvider,
  BlockfrostDRepProvider,
  RateLimiter,
} from "@cardano-sdk/cardano-services-client";
import Bottleneck from "bottleneck";
import { createPersistentCacheStorage } from "../../sdk-loader";
import { AddressType } from "../../sdk-loader";
import type { Storage } from "webextension-polyfill";
import { BlockfrostAddressDiscovery } from "../../adapters/blockfrost-address-discovery";
import { BlockfrostInputResolver } from "../../adapters/blockfrost-input-resolver";
import { initStakePoolService, type ChainName } from "./stake-pool-service";
import { createSafeBlockfrostLogger } from "../../adapters/env-adapter";
import type { BlockfrostConfig } from "../../adapters/env-adapter";
import {
  installBlockfrostRequestGuard,
  type CardanoRuntimeCreatedBy,
} from "./blockfrost-request-guard";
import {
  CardanoRuntimeInactiveError,
  type CardanoRuntimeLease,
} from "../../runtime-lease";

export interface WalletProvidersDependencies {
  /** Releases only resources allocated by this provider set. */
  dispose: () => void;
  assetProvider: AssetProvider;
  networkInfoProvider: NetworkInfoProvider;
  txSubmitProvider: TxSubmitProvider;
  stakePoolProvider: StakePoolProvider;
  utxoProvider: UtxoProvider;
  chainHistoryProvider: ChainHistoryProvider;
  rewardAccountInfoProvider: RewardAccountInfoProvider;
  rewardsProvider: RewardsProvider;
  handleProvider?: any; // Not set by createBlockfrostProviders; reserved for custom provider sets
  addressDiscovery: any; // BlockfrostAddressDiscovery
  inputResolver?: any; // BlockfrostInputResolver
  drepProvider?: DRepProvider; // Stub DRep info until Blockfrost exposes DRep data
}

interface ProvidersConfig {
  blockfrostConfig: BlockfrostConfig & { rateLimiter?: RateLimiter };
  cardanoStakingEnabled?: boolean;
  logger: Logger;
  extensionLocalStorage?: Storage.LocalStorageArea;
  chainName?: ChainName;
  /** Runtime telemetry correlation (optional). */
  runtimeInstanceId?: string;
  runtimeGeneration?: number;
  ownerSwitchGeneration?: number;
  chainId?: string;
  createdBy?: CardanoRuntimeCreatedBy;
  selectedChainIdAtCreate?: string;
  getSelectedChainId?: () => string | undefined;
  runtimeLease?: CardanoRuntimeLease;
  transactionVerifiers?: CardanoTransactionVerifiers;
}

enum CacheName {
  chainHistoryProvider = "chain-history-provider-cache",
  inputResolver = "input-resolver-cache",
  utxoProvider = "utxo-provider-cache",
}

// eslint-disable-next-line no-magic-numbers
const sizeOf1mb = 1024 * 1024;

const cacheAssignment: Record<CacheName, { count: number; size: number }> = {
  [CacheName.chainHistoryProvider]: {
    count: 5_180_160_021,
    // eslint-disable-next-line no-magic-numbers
    size: 30 * sizeOf1mb,
  },
  [CacheName.inputResolver]: {
    count: 65_529_512_340,
    // eslint-disable-next-line no-magic-numbers
    size: 30 * sizeOf1mb,
  },
  [CacheName.utxoProvider]: {
    count: 6_530_251_302,
    // eslint-disable-next-line no-magic-numbers
    size: 30 * sizeOf1mb,
  },
};

export const createBlockfrostProviders = ({
  blockfrostConfig,
  cardanoStakingEnabled = false,
  logger: rawLogger,
  extensionLocalStorage,
  chainName,
  runtimeInstanceId,
  runtimeGeneration,
  ownerSwitchGeneration,
  chainId,
  createdBy,
  selectedChainIdAtCreate,
  getSelectedChainId,
  runtimeLease,
  transactionVerifiers,
}: ProvidersConfig): WalletProvidersDependencies => {
  const logger = createSafeBlockfrostLogger(
    rawLogger,
    blockfrostConfig.projectId
  );
  const ownedRateLimiter = blockfrostConfig.rateLimiter
    ? undefined
    : new Bottleneck({
        reservoir: 500,
        reservoirIncreaseAmount: 100,
        reservoirIncreaseInterval: 1000,
        reservoirIncreaseMaximum: 500,
      });
  const rateLimiter: RateLimiter =
    blockfrostConfig.rateLimiter || ownedRateLimiter!;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    runtimeLease?.signal.removeEventListener("abort", dispose);
    if (ownedRateLimiter) {
      // Disconnect the heartbeat immediately; waiting for executing HTTP jobs
      // in stop() must not keep a revoked runtime's timer alive.
      void ownedRateLimiter
        .disconnect()
        .catch((error) => logger.warn("Rate limiter disconnect failed", error));
      void ownedRateLimiter
        .stop({ dropWaitingJobs: true })
        .catch((error) => logger.warn("Rate limiter shutdown failed", error));
    }
  };
  runtimeLease?.signal.addEventListener("abort", dispose, { once: true });
  if (runtimeLease?.signal.aborted) dispose();

  try {
    const blockfrostClientConfig: BlockfrostClientConfig = {
      projectId: blockfrostConfig.projectId,
      baseUrl: blockfrostConfig.baseUrl,
    };

    // The SDK schedules HTTP after its request method returns. A shared limiter
    // stays caller-owned, so revoke must be checked when that queued job starts.
    const guardedRateLimiter: RateLimiter = {
      schedule: (task) =>
        rateLimiter.schedule(async () => {
          runtimeLease?.assertActive("blockfrost.scheduled");
          if (disposed)
            throw new CardanoRuntimeInactiveError({
              reason: "disposed",
              expectedChainId: chainId ?? "unknown",
              expectedRevision: runtimeLease?.authorityRevision ?? -1,
              expectedGeneration: runtimeLease?.runtimeGeneration ?? -1,
              operation: "blockfrost.scheduled",
              revokeReason: "providers_disposed",
            });
          return task();
        }),
    };
    const blockfrostClient = new BlockfrostClient(blockfrostClientConfig, {
      rateLimiter: guardedRateLimiter,
    });
    installBlockfrostRequestGuard({
      blockfrostClient,
      chainName: chainName || "unknown",
      runtimeInstanceId,
      runtimeGeneration,
      ownerSwitchGeneration,
      chainId,
      createdBy,
      selectedChainIdAtCreate,
      getSelectedChainId,
      runtimeLease,
    });
    const assetClient = blockfrostClient;
    const networkClient = blockfrostClient;
    const rewardsClient = blockfrostClient;
    const stakePoolClient = blockfrostClient;
    const chainHistoryClient = blockfrostClient;
    const dRepClient = blockfrostClient;
    const rewardAccountInfoClient = blockfrostClient;
    const addressDiscoveryClient = blockfrostClient;
    const inputResolverClient = blockfrostClient;
    const utxoClient = blockfrostClient;
    const createNoOpAsyncProvider = <T extends object>(
      base: Partial<{ [K in keyof T]: T[K] }>,
      label: string
    ): T =>
      new Proxy(base as T, {
        get(target: T, prop: string | symbol) {
          if (prop in target) return target[prop as keyof T];
          return async () => {
            logger.warn("[Cardano] no-op provider unknown method", {
              provider: label,
              method: String(prop),
            });
            if (process.env["NODE_ENV"] !== "production") {
              throw new Error(
                `[Cardano] no-op provider '${label}' called unknown method '${String(
                  prop
                )}'`
              );
            }
            return null;
          };
        },
      });
    const noOpHealthCheck = { healthCheck: async () => ({ ok: true }) };
    const createNoOpRewardsProvider = () =>
      createNoOpAsyncProvider<RewardsProvider>(
        {
          ...noOpHealthCheck,
          rewardAccountBalance: async (_args) => BigInt(0),
          rewardsHistory: async (_args) => new Map(),
        },
        "rewardsProvider"
      );
    const createNoOpStakePoolProvider = () =>
      createNoOpAsyncProvider<StakePoolProvider>(
        {
          ...noOpHealthCheck,
          queryStakePools: async () => ({
            pageResults: [],
            totalResultCount: 0,
          }),
          stakePoolStats: async () => ({
            qty: { activating: 0, active: 0, retired: 0, retiring: 0 },
          }),
        },
        "stakePoolProvider"
      );
    const createNoOpRewardAccountInfoProvider = () =>
      createNoOpAsyncProvider<RewardAccountInfoProvider>(
        {
          ...noOpHealthCheck,
          rewardAccountInfo: async (rewardAccount) => {
            return {
              address: rewardAccount,
              credentialStatus: Cardano.StakeCredentialStatus.Unregistered,
              rewardBalance: BigInt(0),
            };
          },
          // Non-staking flow should not call it; return explicit no-portfolio value.
          delegationPortfolio: async (_rewardAccount) => null,
        },
        "rewardAccountInfoProvider"
      );
    const createNoOpDRepProvider = () =>
      createNoOpAsyncProvider<DRepProvider>(
        {
          ...noOpHealthCheck,
          getDRepInfo: async (args) => ({
            id: args.id,
            amount: BigInt(0),
            active: false,
            hasScript: false,
          }),
          getDRepsInfo: async (args) =>
            args.ids.map((id) => ({
              id,
              amount: BigInt(0),
              active: false,
              hasScript: false,
            })),
        },
        "drepProvider"
      );

    const assetProvider = new BlockfrostAssetProvider(assetClient, logger);
    const networkInfoProvider = new BlockfrostNetworkInfoProvider(
      networkClient,
      logger
    );
    const rewardsProvider = cardanoStakingEnabled
      ? new BlockfrostRewardsProvider(rewardsClient, logger)
      : createNoOpRewardsProvider();

    const stakePoolProvider = cardanoStakingEnabled
      ? extensionLocalStorage && chainName
        ? initStakePoolService({
            blockfrostClient: stakePoolClient,
            chainName,
            extensionLocalStorage,
            networkInfoProvider,
          })
        : createNoOpStakePoolProvider()
      : createNoOpStakePoolProvider();

    // This object never exposes the private SDK client or claimed ticket.
    const txSubmitProvider: TxSubmitProvider = Object.freeze({
      healthCheck: () => networkInfoProvider.healthCheck(),
      async submitTx({
        signedTransaction,
      }: Parameters<TxSubmitProvider["submitTx"]>[0]) {
        runtimeLease?.assertActive("blockfrost.submit.claim");
        if (disposed) throw new Error("cardano_runtime_inactive: disposed");
        if (!transactionVerifiers) transactionAuthorizationDenied();
        const cbor = String(signedTransaction);
        const claim = transactionVerifiers.claimSubmission(cbor);
        if (
          claim.signedTransaction !== cbor ||
          !/^[a-f0-9]+$/.test(cbor) ||
          cbor.length % 2
        )
          transactionAuthorizationDenied();
        const claimOwner = Object.freeze({ ...claim.owner });
        if (
          !/^[a-f0-9]{32}$/.test(claim.operationId) ||
          Serialization.Transaction.fromCbor(
            Serialization.TxCBOR(cbor)
          ).getId() !== claim.txId ||
          (chainId && claimOwner.fullChainId !== chainId) ||
          !claimOwner.vaultId ||
          !Number.isSafeInteger(claimOwner.accountIndex)
        )
          transactionAuthorizationDenied();
        const consumeDispatch = claim.consumeDispatch.bind(claim);
        let requested = false;
        let dispatched = false;
        const privateLimiter: RateLimiter = {
          schedule: (task) =>
            guardedRateLimiter.schedule(() => {
              if (!requested || dispatched) transactionAuthorizationDenied();
              consumeDispatch();
              dispatched = true;
              return task();
            }),
        };
        const privateClient = new BlockfrostClient(blockfrostClientConfig, {
          rateLimiter: privateLimiter,
        });
        // Snapshot the real SDK request and validate it against the immutable claim.
        const request = privateClient.request.bind(privateClient);
        privateClient.request = async (endpoint, init) => {
          runtimeLease?.assertActive("blockfrost.submit.request");
          if (
            requested ||
            endpoint !== "tx/submit" ||
            init?.method !== "POST" ||
            !Buffer.isBuffer(init.body) ||
            init.body.toString("hex") !== cbor ||
            new Headers(init.headers).get("content-type") !== "application/cbor"
          )
            transactionAuthorizationDenied();
          requested = true;
          return request(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/cbor" },
            body: Buffer.from(cbor, "hex"),
          });
        };
        const privateProvider = new BlockfrostTxSubmitProvider(
          privateClient,
          logger
        );
        return privateProvider.submitTx({ signedTransaction });
      },
    });

    const chainHistoryCache = extensionLocalStorage
      ? createPersistentCacheStorage({
          extensionLocalStorage,
          fallbackMaxCollectionItemsGuard:
            cacheAssignment[CacheName.chainHistoryProvider].count,
          resourceName: CacheName.chainHistoryProvider,
          quotaInBytes: cacheAssignment[CacheName.chainHistoryProvider].size,
        })
      : {
          get: async (_key: string) => undefined,
          set: async (_key: string, _value: any) => {},
          has: async (_key: string) => false,
          delete: async (_key: string) => {},
          clear: async () => {},
        };

    const chainHistoryProvider = new BlockfrostChainHistoryProvider({
      client: chainHistoryClient,
      cache: chainHistoryCache as any,
      networkInfoProvider,
      logger,
    });

    const dRepProvider = cardanoStakingEnabled
      ? new BlockfrostDRepProvider(dRepClient, logger)
      : createNoOpDRepProvider();

    const rewardAccountInfoProvider = cardanoStakingEnabled
      ? new BlockfrostRewardAccountInfoProvider({
          client: rewardAccountInfoClient,
          dRepProvider,
          logger,
          stakePoolProvider,
        })
      : createNoOpRewardAccountInfoProvider();

    const addressDiscovery = cardanoStakingEnabled
      ? new BlockfrostAddressDiscovery(addressDiscoveryClient, logger)
      : {
          discover: async (addressManager: any) => {
            logger.debug(
              "[Cardano] minimal address discovery enabled (staking disabled)"
            );
            return [
              await addressManager.deriveAddress(
                { index: 0, type: AddressType.External },
                0
              ),
            ];
          },
        };

    const inputResolverCache = extensionLocalStorage
      ? createPersistentCacheStorage({
          extensionLocalStorage,
          fallbackMaxCollectionItemsGuard:
            cacheAssignment[CacheName.inputResolver].count,
          resourceName: CacheName.inputResolver,
          quotaInBytes: cacheAssignment[CacheName.inputResolver].size,
        })
      : {
          get: async (_key: string) => undefined,
          set: async (_key: string, _value: any) => {},
          has: async (_key: string) => false,
          delete: async (_key: string) => {},
          clear: async () => {},
        };

    const inputResolver = new BlockfrostInputResolver({
      cache: inputResolverCache as any,
      client: inputResolverClient,
      logger,
    });

    const utxoCache = extensionLocalStorage
      ? createPersistentCacheStorage({
          extensionLocalStorage,
          fallbackMaxCollectionItemsGuard:
            cacheAssignment[CacheName.utxoProvider].count,
          resourceName: CacheName.utxoProvider,
          quotaInBytes: cacheAssignment[CacheName.utxoProvider].size,
        })
      : {
          get: async (_key: string) => undefined,
          set: async (_key: string, _value: any) => {},
          has: async (_key: string) => false,
          delete: async (_key: string) => {},
          clear: async () => {},
        };

    const utxoProvider = new BlockfrostUtxoProvider({
      cache: utxoCache as any,
      client: utxoClient,
      logger,
    });

    return {
      dispose,
      assetProvider,
      networkInfoProvider,
      txSubmitProvider,
      stakePoolProvider,
      utxoProvider,
      chainHistoryProvider,
      rewardAccountInfoProvider,
      rewardsProvider,
      addressDiscovery,
      inputResolver,
      drepProvider: dRepProvider,
    };
  } catch (error) {
    dispose();
    throw error;
  }
};
