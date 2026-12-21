import { firstValueFrom, take, timeout } from "rxjs";
import { CardanoTxHistoryLoader } from "@keplr-wallet/cardano";
import { CardanoHistoryController } from "./history-controller";
import { CardanoTxHistoryStore } from "./tx-history-store";
import { projectCapturedReceipts } from "./cardano-pending-history";
import { projectHistoryTransaction } from "./history-projection";
import {
  serializeCardanoFinancialBalance,
  projectCardanoAssetMetadata,
  CardanoFinancialSnapshot,
} from "./financial-read";
import type { CardanoProviderStatusResponse } from "./messages";
import { getBlockfrostLimitPresentation } from "./blockfrost-limit-presentation";
import {
  getBlockfrostProviderFailure,
  isBlockfrostRateLimitError,
  getBlockfrostChainNameFromNetwork,
  resetBlockfrostRateLimitTelemetry,
} from "@keplr-wallet/cardano";
import { BlockfrostCredentialsStore } from "./blockfrost-credentials-store";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
import { BlockfrostCredentialsOperations } from "./blockfrost-credentials-ops";
import type { KVStore } from "@keplr-wallet/common";
import { CardanoOutgoingJournal } from "./outgoing-journal";
import {
  CardanoWalletManager,
  CardanoWalletManagerCreateOptions,
  mapCardanoMinimumViolation,
  cardanoMalformedMinimumPayloadError,
  formatLegacyMinimumViolationLovelaceError,
} from "@keplr-wallet/cardano";
import { ChainsService } from "../chains/service";
import { KeyRingService } from "../keyring/service";
import { VaultService } from "../vault";
import {
  CardanoRuntimeSupervisor,
  CardanoRuntimeOwner,
  createVaultRuntime,
} from "./runtime-supervisor";
import { NetworkAuthoritySnapshot } from "../chains/authority";
import { CardanoRuntimeNotReadyError } from "./ensure-errors";

import { CardanoTransactionCoordinator } from "./transaction-coordinator";
import type {
  SendAdaRequest,
  ConfirmSendAdaRequest,
} from "./transaction-types";

/** Production lifecycle bridge. The adapter remains keys-only; supervisor owns the sole runtime. */
export class CardanoService {
  readonly bootId = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
  readonly #transactions: CardanoTransactionCoordinator;
  readonly supervisor: CardanoRuntimeSupervisor;
  private snapshot?: NetworkAuthoritySnapshot;
  readonly credentialsRuntime: BlockfrostCredentialsRuntime;
  readonly credentials: BlockfrostCredentialsOperations;
  private readonly history: CardanoHistoryController;
  private identityPending = false;
  private hydrated = false;
  private disposed = false;
  private manager?: CardanoWalletManager;
  private advertised = false;
  private readonly subscriptions: (() => void)[] = [];

  constructor(
    private readonly vault: VaultService,
    private readonly keyRing: KeyRingService,
    private readonly chains: ChainsService,
    private readonly runtimeOptions: Pick<
      CardanoWalletManagerCreateOptions,
      "blockfrostConfig"
    > = {},
    outgoingStore?: KVStore,
    historyStore?: KVStore
  ) {
    this.credentialsRuntime = new BlockfrostCredentialsRuntime(
      new BlockfrostCredentialsStore(vault),
      chains,
      vault
    );
    this.credentials = new BlockfrostCredentialsOperations(
      this.credentialsRuntime
    );
    const outgoingJournal = outgoingStore
      ? new CardanoOutgoingJournal(outgoingStore)
      : undefined;
    this.#transactions = new CardanoTransactionCoordinator(
      this,
      outgoingJournal,
      (password) => this.keyRing.checkUserPassword(password)
    );
    this.supervisor = new CardanoRuntimeSupervisor(
      {
        getAttachedInstanceId: () => this.manager?.getRuntimeInstanceId(),
        invalidateAdvertisedReadiness: () => {
          this.advertised = false;
        },
        isReady: () => this.advertised && !!this.manager?.hasWallet(),
        disposeRuntimeIfInstance: (id) => this.disposeRuntimeIfInstance(id),
        createAndAttach: async (context) => {
          const version = this.credentialsRuntime.captureVersion(
            context.owner.fullChainId
          );
          const blockfrostConfig =
            this.runtimeOptions.blockfrostConfig !== undefined
              ? this.runtimeOptions.blockfrostConfig
              : this.credentialsRuntime.resolve(version);
          context.assertStillOwner();
          this.credentialsRuntime.assertVersion(version);
          const candidate = await createVaultRuntime(this.vault, context, {
            blockfrostConfig,
            transactionVerifiers: this.#transactions.verifiersFor(
              context.owner
            ),
          });
          try {
            context.assertStillOwner();
            if (!candidate.hasWallet())
              throw new CardanoRuntimeNotReadyError(
                candidate.getRuntimeStatus()
              );
            if (this.manager)
              this.disposeRuntimeIfInstance(
                this.manager.getRuntimeInstanceId()
              );
            this.manager = candidate;
            candidate.markAttached();
            this.advertised = true;
          } catch (error) {
            candidate.dispose();
            throw error;
          }
        },
      },
      () => this.readOwner()
    );
    this.history = new CardanoHistoryController(
      {
        owner: () => this.getOwner(),
        receipts: async (visible) => {
          const owner = this.getOwner();
          const version = this.credentialsRuntime.captureVersion(
            owner.fullChainId
          );
          const manager = this.getManager();
          const check = () => {
            this.credentialsRuntime.assertVersion(version);
            if (
              JSON.stringify(this.getOwner()) !== JSON.stringify(owner) ||
              this.getManager() !== manager
            )
              throw new Error("Cardano history owner revoked");
          };
          const records = visible
            ? await this.reconcileOutgoing()
            : (await outgoingJournal?.scan()) || [];
          check();
          let metadata: Map<string, unknown> | undefined;
          if (visible && manager?.hasWallet()) {
            try {
              metadata = await firstValueFrom(
                manager.getWallet().assetInfo$.pipe(take(1), timeout(1000))
              );
            } catch {
              // Metadata is optional; ownership revocation below is not.
            }
            check();
          }
          return projectCapturedReceipts(records, owner, metadata);
        },
        limited: isBlockfrostRateLimitError,
        open: async (owner, assertActive) => {
          const checkOwner = () => {
            if (JSON.stringify(this.getOwner()) !== JSON.stringify(owner))
              throw new Error("Cardano history owner revoked");
          };
          const check = () => {
            assertActive();
            checkOwner();
          };
          await this.ensureReady();
          check();
          const manager = this.getManager();
          if (!manager) throw new Error("Cardano history unavailable");
          const rawAddresses = await manager.getAddresses();
          check();
          if (!Array.isArray(rawAddresses))
            throw new Error("Cardano history addresses unavailable");
          const addresses = rawAddresses.map((a) => a.address);
          const provider = manager.getChainHistoryProvider();
          const wallet = manager.getWallet();
          const loader = new CardanoTxHistoryLoader(provider, addresses);
          let eras: any;
          try {
            eras = await firstValueFrom(
              wallet.eraSummaries$.pipe(take(1), timeout(1000))
            );
          } catch {
            /* explicit timestamp fallback */
          }
          check();
          return {
            read: async (more, assertReadActive) => {
              const check = () => {
                assertReadActive();
                checkOwner();
              };
              check();
              const page = await (more ? loader.loadMore() : loader.refresh());
              check();
              const items = await Promise.all(
                page.transactions.map((tx) =>
                  projectHistoryTransaction(
                    tx,
                    wallet,
                    provider,
                    addresses,
                    owner.fullChainId,
                    eras
                  )
                )
              );
              check();
              let metadata: any;
              try {
                metadata = await firstValueFrom(
                  wallet.assetInfo$.pipe(take(1), timeout(1000))
                );
              } catch {
                /* explicit partial metadata */
              }
              check();
              for (const item of items)
                if (item.assets)
                  item.assets = item.assets.map((asset) => {
                    const meta = projectCardanoAssetMetadata(
                      asset.assetId,
                      metadata instanceof Map
                        ? metadata.get(asset.assetId)
                        : undefined
                    );
                    return {
                      ...asset,
                      displayName: meta.name,
                      ticker: meta.ticker,
                      decimals: meta.decimals,
                      fingerprint: meta.fingerprint,
                    };
                  });
              return { items, mightHaveMore: page.mightHaveMore };
            },
          };
        },
      },
      historyStore ? new CardanoTxHistoryStore(historyStore) : undefined
    );
    this.subscriptions.push(
      this.credentialsRuntime.subscribeInvalidation(() => {
        this.history.invalidate();
        this.supervisor.invalidate("blockfrost_configuration");
      }),
      keyRing.addIdentityTransitionHandler((event) => {
        this.history.invalidate();
        this.identityPending = event.phase === "begin";
        this.supervisor.invalidate("identity_" + event.phase);
      }),
      vault.addSessionTransitionHandler((event) => {
        this.history.invalidate();
        this.supervisor.invalidate("session_" + event.reason);
      }),
      vault.addVaultRemovedHandler((type) => {
        if (type === "keyRing") {
          this.history.invalidate();
          this.supervisor.invalidate("vault_removed");
        }
      }),
      chains.subscribeRuntimeContext((snapshot) => {
        this.snapshot = { ...snapshot };
        this.credentialsRuntime.invalidate();
        // Publications do not expose the edited chain; conservatively reset diagnostics
        // for the exact current registry rather than preserving an old endpoint's quota.
        for (const info of chains.getModularChainInfos()) {
          const family = chains.resolveRegisteredChainFamily(info.chainId);
          if (family?.family === "cardano")
            resetBlockfrostRateLimitTelemetry(
              getBlockfrostChainNameFromNetwork(family.network)
            );
        }
      })
    );
  }
  async init(): Promise<void> {
    const context = await this.chains.getRuntimeContext();
    if (this.disposed) throw new Error("Cardano service disposed");
    this.snapshot = context.snapshot;
    this.hydrated = true;
  }
  get isIdentityTransitionPending(): boolean {
    return this.identityPending;
  }

  private readOwner(): Omit<CardanoRuntimeOwner, "runtimeGeneration"> {
    if (
      !this.hydrated ||
      this.disposed ||
      this.identityPending ||
      this.vault.isLocked ||
      !this.snapshot
    )
      throw new Error("KeyRing not ready for Cardano initialization");
    const vaultId = this.keyRing.selectedVaultId;
    const record = this.vault.getVault("keyRing", vaultId);
    const path = record?.insensitive["bip44Path"];
    const accountIndex =
      path && typeof path === "object" ? path["account"] : undefined;
    if (
      !record ||
      this.keyRing.cardano.capability(vaultId) !== "supported" ||
      typeof accountIndex !== "number" ||
      !Number.isSafeInteger(accountIndex) ||
      accountIndex < 0 ||
      accountIndex >= 0x80000000
    )
      throw new Error("Unsupported Cardano vault");
    if (
      this.chains.resolveRegisteredChainFamily(this.snapshot.chainId)
        ?.family !== "cardano"
    )
      throw new Error("network_context_invalid_for_cardano");
    return {
      bootId: this.bootId,
      vaultId,
      accountIndex,
      fullChainId: this.snapshot.chainId,
      authorityRevision: this.snapshot.revision,
      vaultSessionEpoch: this.vault.vaultSessionEpoch,
      selectionEpoch: this.keyRing.identityRevision,
      configGeneration: this.credentialsRuntime.generation,
    };
  }
  async getProviderStatus(
    chainId: string
  ): Promise<CardanoProviderStatusResponse> {
    const network = this.credentialsRuntime.registeredNetwork(chainId);
    const base = () => ({
      chainId,
      configGeneration: this.credentialsRuntime.generation,
    });
    if (this.vault.isLocked)
      return { ...base(), state: "locked", configSource: "none" };
    const version = this.credentialsRuntime.captureVersion(chainId);
    try {
      const prefs = this.credentialsRuntime.store.getPrefs(network);
      let blockfrostLimit = getBlockfrostLimitPresentation(network, prefs);
      if (this.snapshot?.chainId !== chainId)
        return {
          ...base(),
          state: "not_ready",
          configSource: blockfrostLimit.activeKeySource,
          blockfrostLimit,
        };
      let readinessFailed = false;
      let currentQuotaFailure = false;
      try {
        await this.ensureReady();
      } catch (error) {
        readinessFailed = true;
        currentQuotaFailure = isBlockfrostRateLimitError(error);
      }
      this.credentialsRuntime.assertVersion(version);
      blockfrostLimit = getBlockfrostLimitPresentation(
        network,
        prefs,
        currentQuotaFailure
      );
      const failure = getBlockfrostProviderFailure(
        getBlockfrostChainNameFromNetwork(network)
      );
      const limited =
        blockfrostLimit.showBuiltinLimitCta ||
        blockfrostLimit.showUserKeyLimitWarning;
      return {
        ...base(),
        state: limited
          ? "blockfrost_rate_limited"
          : readinessFailed ||
            (failure && failure !== "not_found") ||
            !this.isReady()
          ? "provider_unavailable"
          : "ready",
        configSource: blockfrostLimit.activeKeySource,
        blockfrostLimit,
      };
    } catch {
      return {
        ...base(),
        state: this.vault.isLocked ? "locked" : "provider_unavailable",
        configSource: "none",
      };
    }
  }
  async getFinancialSnapshot(
    chainId: string
  ): Promise<CardanoFinancialSnapshot> {
    const owner = this.getOwner();
    if (owner.fullChainId !== chainId)
      throw new Error("Cardano chain mismatch");
    const version = this.credentialsRuntime.captureVersion(chainId);
    await this.ensureReady();
    const manager = this.getManager();
    const check = () => {
      this.credentialsRuntime.assertVersion(version);
      const current = this.getOwner();
      if (
        !manager ||
        manager !== this.getManager() ||
        (Object.keys(owner) as (keyof CardanoRuntimeOwner)[]).some(
          (key) => current[key] !== owner[key]
        )
      )
        throw new Error("Cardano financial owner revoked");
    };
    check();
    try {
      const [raw, addresses] = await Promise.all([
        manager!.getBalance(),
        manager!.getAddresses(),
      ]);
      check();
      const address = Array.isArray(addresses)
        ? addresses[0]?.address
        : undefined;
      if (typeof address !== "string" || !address)
        throw new Error("Cardano address unavailable");
      return {
        owner: { ...owner },
        address,
        ...serializeCardanoFinancialBalance(raw),
      };
    } catch {
      check();
      throw new Error("Cardano balance unavailable. Please retry.");
    }
  }
  getLimitPresentation(chainId: string, forceRateLimited = false) {
    const network = this.credentialsRuntime.registeredNetwork(chainId);
    const version = this.credentialsRuntime.captureVersion(chainId);
    const result = getBlockfrostLimitPresentation(
      network,
      this.credentialsRuntime.store.getPrefs(network),
      forceRateLimited
    );
    this.credentialsRuntime.assertVersion(version);
    return result;
  }
  buildSendAdaTxDraft(params: SendAdaRequest) {
    return this.#transactions.build(params);
  }
  requestSendAdaTxDraftApproval(draftId: string, chainId: string) {
    return this.#transactions.requestApproval(draftId, chainId);
  }
  confirmSendAdaTxDraft(request: ConfirmSendAdaRequest) {
    return this.#transactions.confirm(request);
  }
  discardSendAdaTxDraft(draftId: string, chainId: string): void {
    this.#transactions.discard(draftId, chainId);
  }
  async estimateSendAda(params: SendAdaRequest) {
    const result = await this.#transactions.estimate(params);
    if (result.kind === "minimum_violation") {
      const violation = mapCardanoMinimumViolation({
        minimumOutputLovelace: result.minimumOutputLovelace,
        coinMissingLovelace: result.coinMissingLovelace,
      });
      if (!violation)
        throw cardanoMalformedMinimumPayloadError(
          "Failed to estimate Cardano transaction"
        );
      throw new Error(formatLegacyMinimumViolationLovelaceError({ violation }));
    }
    const { fee, total, minAdaForTokens } = result;
    return { fee, total, minAdaForTokens };
  }
  /** Max-ADA probe/refinement, bound to the captured signing owner. */
  async getMaxSpendableAda(params: {
    sender: string;
    recipient?: string;
    memo?: string;
    chainId: string;
  }): Promise<string> {
    const owner = this.getOwner();
    if (owner.fullChainId !== params.chainId)
      throw new Error("Cardano chain mismatch");
    await this.ensureReady();
    const manager = this.getManager();
    const check = () => {
      const current = this.getOwner();
      if (
        !manager ||
        this.getManager() !== manager ||
        (Object.keys(owner) as (keyof CardanoRuntimeOwner)[]).some(
          (key) => current[key] !== owner[key]
        )
      )
        throw new Error("Cardano transaction owner revoked");
    };
    check();
    const balanceRaw = await manager!.getBalance();
    check();
    const balance: bigint = balanceRaw?.utxo?.available?.coins ?? BigInt(0);
    if (balance <= BigInt(0)) return "0";
    const to = params.recipient || params.sender;
    const STEP = BigInt(1_000_000),
      MAX_BUFFER = BigInt(10_000_000);
    const probeAmount = balance - STEP;
    if (probeAmount <= BigInt(0)) return "0";
    const insufficient = (error: unknown) => {
      const message =
        error instanceof Error ? error.message : String(error ?? "");
      return (
        message.toLowerCase().includes("insufficient") ||
        message.includes("UTxO Balance Insufficient") ||
        message.includes("UTxO Fully Depleted")
      );
    };
    const estimate = async (amount: bigint) => {
      check();
      const result = await this.estimateSendAda({
        to,
        amount: amount.toString(),
        memo: params.memo,
        chainId: params.chainId,
      });
      check();
      return result;
    };
    let probe;
    try {
      probe = await estimate(probeAmount);
    } catch (error) {
      check();
      if (!insufficient(error)) throw error;
      return "0";
    }
    const max =
      balance - BigInt(probe.fee) - BigInt(probe.minAdaForTokens || "0");
    if (max <= BigInt(0)) return "0";
    for (let buffer = BigInt(0); buffer <= MAX_BUFFER; buffer += STEP) {
      const amount = max - buffer;
      if (amount <= BigInt(0)) return "0";
      try {
        await estimate(amount);
        return amount.toString();
      } catch (error) {
        check();
        if (!insufficient(error)) throw error;
      }
    }
    return "0";
  }
  getTxHistory(chainId: string, visible = true) {
    return this.history.read(chainId, false, visible);
  }
  loadMoreTxHistory(chainId: string, visible = true) {
    return this.history.read(chainId, true, visible);
  }
  getTrackedTxStatus(chainId: string, txId: string) {
    return this.history.tracked(chainId, txId);
  }
  getHasOutgoingPendingSpend(chainId: string): Promise<boolean> {
    return this.#transactions.hasOutgoing(chainId);
  }
  reconcileOutgoing() {
    return this.#transactions.reconcile();
  }
  ensureReady(): Promise<void> {
    return this.supervisor.ensureReady();
  }
  isReady(): boolean {
    return this.supervisor.isReady();
  }
  getManager(): CardanoWalletManager | undefined {
    return this.manager;
  }
  getOwner(): Readonly<CardanoRuntimeOwner> {
    return this.supervisor.captureOwner();
  }
  disposeRuntimeIfInstance(id: string | undefined): boolean {
    if (!id || this.manager?.getRuntimeInstanceId() !== id) return false;
    const old = this.manager;
    this.manager = undefined;
    this.advertised = false;
    old.markDetached();
    old.dispose();
    return true;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.history.invalidate();
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    this.supervisor.dispose();
  }
}
