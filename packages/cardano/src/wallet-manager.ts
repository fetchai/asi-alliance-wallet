import { loadCryptoSdk, loadKeyManagement, loadWalletSdk } from "./sdk-loader";
import {
  createKeyAgentCapabilities,
  signingContextJson,
  type CardanoPublicKeyCapability,
} from "./key-agent-capabilities";
import type { CardanoTransactionVerifiers } from "./transaction-authorization";
import { firstValueFrom } from "rxjs";
import {
  getNetworkConfig,
  isCardanoStakingEnabled,
  isValidApiKey,
  type BlockfrostConfig,
} from "./adapters/env-adapter";
import type { CardanoNetwork } from "./utils/network";
import { getBlockfrostChainNameFromNetwork } from "./utils/blockfrost-network-mapper";
import { Cardano, type Serialization } from "@cardano-sdk/core";
import {
  createRuntimeInstanceId,
  markCardanoRuntimeDisposed,
  type CardanoRuntimeCreatedBy,
} from "./wallet/lib/blockfrost-request-guard";
import {
  isCardanoRuntimeInactiveError,
  type CardanoRuntimeLease,
} from "./runtime-lease";

export type CardanoRuntimeStatus =
  | "not_initialized"
  | "provider_unavailable"
  | "ready";

export type CardanoWalletManagerCreateOptions = {
  mnemonicWords: string[];
  network: CardanoNetwork;
  accountIndex?: number;
  passphrase?: Uint8Array;
  /** undefined = built-in env config; null = provider unavailable without throw */
  blockfrostConfig?: BlockfrostConfig | null;
  /** Runtime ownership metadata for lease correlation */
  runtimeGeneration?: number;
  ownerSwitchGeneration?: number;
  chainId?: string;
  createdBy?: CardanoRuntimeCreatedBy;
  selectedChainIdAtCreate?: string;
  getSelectedChainId?: () => string | undefined;
  runtimeLease?: CardanoRuntimeLease;
  transactionVerifiers?: CardanoTransactionVerifiers;
};

export class CardanoWalletManager {
  private wallet: any;
  private wsProvider: any;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 5;
  readonly #keyAgent: CardanoPublicKeyCapability;
  private chainHistoryProvider: any;
  private readonly cardanoStakingEnabled: boolean;
  private runtimeStatus: CardanoRuntimeStatus = "not_initialized";
  private readonly runtimeInstanceId: string;
  private runtimeGeneration?: number;
  private ownerSwitchGeneration?: number;
  private chainId?: string;
  private createdBy?: CardanoRuntimeCreatedBy;
  private disposed = false;
  private attached = false;
  private revokeManager?: () => void;
  private disposeProviders?: () => void;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private readonly wsListeners: [string, (...args: any[]) => void][] = [];

  private constructor(
    wallet: any,
    keyAgent: any,
    wsProvider?: any,
    runtimeStatus: CardanoRuntimeStatus = "not_initialized",
    cardanoStakingEnabled = false,
    runtimeInstanceId: string = createRuntimeInstanceId()
  ) {
    this.wallet = wallet;
    this.#keyAgent = keyAgent;
    this.wsProvider = wsProvider;
    this.runtimeStatus = runtimeStatus;
    this.cardanoStakingEnabled = cardanoStakingEnabled;
    this.runtimeInstanceId = runtimeInstanceId;
    if (this.wallet) {
      this.setupWSErrorHandling();
    }
  }

  getRuntimeInstanceId(): string {
    return this.runtimeInstanceId;
  }

  getRuntimeTelemetryMeta(): {
    attached: boolean;
    chainId?: string;
    createdBy?: CardanoRuntimeCreatedBy;
    disposed: boolean;
    ownerSwitchGeneration?: number;
    runtimeGeneration?: number;
    runtimeInstanceId: string;
  } {
    return {
      attached: this.attached,
      chainId: this.chainId,
      createdBy: this.createdBy,
      disposed: this.disposed,
      ownerSwitchGeneration: this.ownerSwitchGeneration,
      runtimeGeneration: this.runtimeGeneration,
      runtimeInstanceId: this.runtimeInstanceId,
    };
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  isAttached(): boolean {
    return this.attached;
  }

  markAttached(_options?: { replacedInstanceId?: string }): void {
    this.attached = true;
  }

  markDetached(): void {
    this.attached = false;
  }

  private setupWSErrorHandling() {
    if (!this.wsProvider) return;

    const handleReconnect = () => {
      if (
        this.disposed ||
        this.reconnectTimer ||
        this.reconnectAttempts >= this.maxReconnectAttempts
      )
        return;
      this.reconnectAttempts++;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        if (this.disposed) return;
        try {
          this.wsProvider?.connect?.();
        } catch (error) {
          console.warn("WebSocket reconnect failed:", error);
        }
      }, Math.pow(2, this.reconnectAttempts) * 1000);
    };
    const connected = () => {
      if (this.disposed) return;
      this.reconnectAttempts = 0;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    };
    for (const [event, listener] of [
      ["connect", connected],
      ["disconnect", handleReconnect],
      ["error", handleReconnect],
    ] as [string, () => void][]) {
      this.wsProvider.on?.(event, listener);
      this.wsListeners.push([event, listener]);
    }
  }

  static async create({
    mnemonicWords,
    network,
    accountIndex = 0,
    passphrase = new Uint8Array(),
    blockfrostConfig,
    runtimeGeneration,
    ownerSwitchGeneration,
    chainId,
    createdBy = "unknown",
    selectedChainIdAtCreate,
    getSelectedChainId,
    runtimeLease,
    transactionVerifiers,
  }: CardanoWalletManagerCreateOptions): Promise<CardanoWalletManager> {
    const runtimeInstanceId = createRuntimeInstanceId();
    let managerDisposed = false;
    const assertLeaseActive = (operation: string) => {
      if (managerDisposed)
        throw new Error("cardano_runtime_inactive: disposed");
      runtimeLease?.assertActive(operation);
    };

    assertLeaseActive("manager.create.before_imports");

    const { SodiumBip32Ed25519 } = await loadCryptoSdk();
    assertLeaseActive("manager.create.after_crypto_import");
    const { InMemoryKeyAgent } = await loadKeyManagement();
    assertLeaseActive("manager.create.after_key_management_import");
    const { Cardano } = await import("@cardano-sdk/core");

    const bip32Ed25519 = await SodiumBip32Ed25519.create();
    assertLeaseActive("manager.create.after_bip32");
    const keyAgent = await InMemoryKeyAgent.fromBip39MnemonicWords(
      {
        mnemonicWords,
        accountIndex,
        purpose: 1852,
        chainId:
          network === "mainnet"
            ? Cardano.ChainIds.Mainnet
            : network === "preprod"
            ? Cardano.ChainIds.Preprod
            : network === "sanchonet"
            ? Cardano.ChainIds.Sanchonet
            : Cardano.ChainIds.Preview,
        getPassphrase: async () => {
          assertLeaseActive("keyagent.getPassphrase");
          return passphrase;
        },
      },
      { bip32Ed25519, logger: console }
    );
    assertLeaseActive("manager.create.after_key_agent");

    const capabilities = createKeyAgentCapabilities(
      keyAgent,
      assertLeaseActive,
      transactionVerifiers
    );
    const cardanoStakingEnabled = isCardanoStakingEnabled();
    const resolvedConfig =
      blockfrostConfig === undefined
        ? getNetworkConfig(network)
        : blockfrostConfig;

    const normalizedProjectId = resolvedConfig?.projectId?.trim();

    if (!resolvedConfig || !isValidApiKey(normalizedProjectId)) {
      assertLeaseActive("manager.create.before_unavailable_return");
      const manager = new CardanoWalletManager(
        undefined,
        capabilities.publicView,
        undefined,
        "provider_unavailable",
        cardanoStakingEnabled,
        runtimeInstanceId
      );
      manager.revokeManager = () => {
        managerDisposed = true;
      };
      manager.chainHistoryProvider = undefined;
      manager.runtimeGeneration = runtimeGeneration;
      manager.ownerSwitchGeneration = ownerSwitchGeneration;
      manager.chainId = chainId;
      manager.createdBy = createdBy;
      return manager;
    }

    const normalizedConfig: BlockfrostConfig = {
      ...resolvedConfig,
      projectId: normalizedProjectId!,
    };

    let wallet: any = undefined;
    let chainHistoryProvider: any = undefined;
    let disposeProviders: (() => void) | undefined;

    try {
      assertLeaseActive("manager.create.before_full_wallet");
      const created = await this.createFullWallet(
        normalizedConfig,
        capabilities.sdkView,
        cardanoStakingEnabled,
        network,
        {
          runtimeInstanceId,
          runtimeGeneration,
          ownerSwitchGeneration,
          chainId,
          createdBy,
          selectedChainIdAtCreate,
          getSelectedChainId,
          runtimeLease,
          transactionVerifiers,
        }
      );
      wallet = created.wallet;
      disposeProviders = created.providers?.dispose;
      chainHistoryProvider = created.providers?.chainHistoryProvider;
      assertLeaseActive("manager.create.before_return");
    } catch (error) {
      // createFullWallet may have patched Blockfrost request before failing.
      markCardanoRuntimeDisposed(runtimeInstanceId);
      disposeProviders?.();
      if (wallet) {
        CardanoWalletManager.shutdownOrphanWallet(wallet);
        wallet = undefined;
      }

      if (isCardanoRuntimeInactiveError(error)) {
        throw error;
      }

      throw new Error(
        "[CardanoWalletManager] provider_unavailable: wallet_init_failed: " +
          (error instanceof Error ? error.message : String(error))
      );
    }

    const manager = new CardanoWalletManager(
      wallet,
      capabilities.publicView,
      undefined,
      wallet ? "ready" : "provider_unavailable",
      cardanoStakingEnabled,
      runtimeInstanceId
    );
    manager.revokeManager = () => {
      managerDisposed = true;
    };
    manager.disposeProviders = disposeProviders;
    manager.chainHistoryProvider = chainHistoryProvider;
    manager.runtimeGeneration = runtimeGeneration;
    manager.ownerSwitchGeneration = ownerSwitchGeneration;
    manager.chainId = chainId;
    manager.createdBy = createdBy;
    return manager;
  }

  private static shutdownOrphanWallet(wallet: any): void {
    if (!wallet || typeof wallet.shutdown !== "function") {
      return;
    }
    try {
      wallet.shutdown();
    } catch {
      console.warn(
        "[CardanoWalletManager] Failed to shutdown orphan personal wallet"
      );
    }
  }

  private static async createFullWallet(
    networkConfig: BlockfrostConfig,
    keyAgent: any,
    cardanoStakingEnabled: boolean,
    network: CardanoNetwork,
    telemetry?: {
      runtimeInstanceId: string;
      runtimeGeneration?: number;
      ownerSwitchGeneration?: number;
      chainId?: string;
      createdBy?: CardanoRuntimeCreatedBy;
      selectedChainIdAtCreate?: string;
      getSelectedChainId?: () => string | undefined;
      runtimeLease?: CardanoRuntimeLease;
      transactionVerifiers?: CardanoTransactionVerifiers;
    }
  ): Promise<{ wallet: any; providers: any }> {
    const assertLeaseActive = (operation: string) => {
      telemetry?.runtimeLease?.assertActive(operation);
    };

    assertLeaseActive("createFullWallet.before_wallet_import");
    const walletModule = await loadWalletSdk();
    const { createPersonalWallet, storage, DEFAULT_POLLING_CONFIG } =
      walletModule;
    assertLeaseActive("createFullWallet.after_wallet_import");
    const KeyManagement = await loadKeyManagement();
    assertLeaseActive("createFullWallet.after_key_management_import");
    const { createBlockfrostProviders } = await import(
      "./wallet/lib/providers"
    );

    let extensionLocalStorage: any = undefined;
    try {
      // Use require to avoid TypeScript errors with webextension-polyfill
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const webextensionPolyfill = require("webextension-polyfill");
      if (webextensionPolyfill?.storage?.local) {
        extensionLocalStorage = webextensionPolyfill.storage.local;
      }
    } catch (error) {
      // If webextension-polyfill not available, use in-memory cache fallback
    }

    const chainName = getBlockfrostChainNameFromNetwork(network);

    assertLeaseActive("createFullWallet.before_providers");
    const providers = createBlockfrostProviders({
      blockfrostConfig: networkConfig,
      cardanoStakingEnabled,
      logger: console,
      extensionLocalStorage,
      chainName,
      runtimeInstanceId: telemetry?.runtimeInstanceId,
      runtimeGeneration: telemetry?.runtimeGeneration,
      ownerSwitchGeneration: telemetry?.ownerSwitchGeneration,
      chainId: telemetry?.chainId,
      createdBy: telemetry?.createdBy,
      selectedChainIdAtCreate: telemetry?.selectedChainIdAtCreate,
      getSelectedChainId: telemetry?.getSelectedChainId,
      runtimeLease: telemetry?.runtimeLease,
      transactionVerifiers: telemetry?.transactionVerifiers,
    });

    let wallet: any;
    try {
      const { mode: walletStoresMode, stores } = this.createWalletStores(
        storage,
        extensionLocalStorage
      );
      const pollingConfig = this.createPollingConfig(
        DEFAULT_POLLING_CONFIG,
        cardanoStakingEnabled
      );
      console.debug("[Cardano] wallet runtime config", {
        cardanoStakingEnabled,
        pollInterval:
          (pollingConfig as any).interval ??
          (pollingConfig as any).pollInterval,
        runtimeInstanceId: telemetry?.runtimeInstanceId,
        walletStoresMode,
      });
      const asyncKeyAgent = KeyManagement.util.createAsyncKeyAgent(keyAgent);
      const witnesser =
        KeyManagement.util.createBip32Ed25519Witnesser(asyncKeyAgent);
      const bip32Account = (await KeyManagement.Bip32Account.fromAsyncKeyAgent(
        asyncKeyAgent
      )) as any;

      assertLeaseActive("createFullWallet.before_personal_wallet");
      wallet = createPersonalWallet(
        {
          name: "Cardano Wallet",
          polling: pollingConfig,
        },
        {
          logger: console,
          ...providers,
          stores,
          witnesser,
          bip32Account,
        }
      );
      assertLeaseActive("createFullWallet.after_personal_wallet");
      return { wallet, providers };
    } catch (error) {
      // Lease may be revoked after createPersonalWallet starts pollers.
      CardanoWalletManager.shutdownOrphanWallet(wallet);
      providers.dispose();
      throw error;
    }
  }

  private static createWalletStores(storage: any, extensionLocalStorage: any) {
    const createPersistentWalletStores = (storage as any)
      .createPersistentWalletStores;
    if (createPersistentWalletStores && extensionLocalStorage) {
      try {
        const persistentStores = createPersistentWalletStores({
          extensionLocalStorage,
        });
        if (persistentStores) {
          return {
            mode: "persistent",
            stores: persistentStores,
          };
        }
        console.warn(
          "[Cardano] persistent wallet stores returned empty value, falling back to in-memory"
        );
      } catch (error) {
        console.warn(
          "[Cardano] persistent wallet stores unavailable, falling back to in-memory",
          error
        );
      }
    }
    return {
      mode: "memory",
      stores: storage.createInMemoryWalletStores(),
    };
  }

  private static createPollingConfig(
    defaultPollingConfig: any,
    cardanoStakingEnabled: boolean
  ) {
    const intervalKey =
      typeof defaultPollingConfig.pollInterval === "number"
        ? "pollInterval"
        : typeof defaultPollingConfig.interval === "number"
        ? "interval"
        : undefined;
    if (!intervalKey) {
      console.warn("[Cardano] unexpected polling config shape", {
        defaultPollingConfig,
      });
      return defaultPollingConfig;
    }

    const baseInterval = defaultPollingConfig[intervalKey];
    const envInterval = Number(process.env["CARDANO_POLL_INTERVAL_MS"] || "");
    const hasEnvInterval = Number.isFinite(envInterval) && envInterval > 0;

    const nextInterval = hasEnvInterval
      ? envInterval
      : !cardanoStakingEnabled
      ? Math.max(baseInterval * 2, 60_000)
      : baseInterval;

    return {
      ...defaultPollingConfig,
      [intervalKey]: nextInterval,
    };
  }

  async getBalance() {
    if (!this.wallet) {
      throw new Error("provider_error: wallet_unavailable");
    }

    try {
      // Use timeout to prevent hanging on Blockfrost errors
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error("Balance fetch timeout")), 10000);
      });

      const balancePromise = Promise.all([
        firstValueFrom(this.wallet.balance.utxo.available$),
        firstValueFrom(this.wallet.balance.utxo.total$),
        firstValueFrom(this.wallet.balance.utxo.unspendable$),
        this.cardanoStakingEnabled
          ? firstValueFrom(this.wallet.balance.rewardAccounts.rewards$)
          : Promise.resolve(BigInt(0)),
        this.cardanoStakingEnabled
          ? firstValueFrom(this.wallet.balance.rewardAccounts.deposit$)
          : Promise.resolve(BigInt(0)),
        firstValueFrom(this.wallet.assetInfo$).catch(() => new Map()),
      ]);

      const [available, total, unspendable, rewards, deposits, assetInfo] =
        (await Promise.race([balancePromise, timeoutPromise])) as any;

      return {
        utxo: {
          available: available || { coins: BigInt(0), utxos: [] },
          total: total || { coins: BigInt(0), utxos: [] },
          unspendable: unspendable || { coins: BigInt(0), utxos: [] },
        },
        rewards: rewards || BigInt(0),
        deposits: deposits || BigInt(0),
        assetInfo: assetInfo || new Map(),
      };
    } catch (error: any) {
      throw new Error(
        `provider_error: balance_unavailable: ${error?.message || "unknown"}`
      );
    }
  }

  async getAddresses() {
    if (!this.wallet) {
      throw new Error("provider_error: addresses_unavailable");
    }

    try {
      return await firstValueFrom(this.wallet.addresses$);
    } catch (error) {
      throw new Error(
        `provider_error: addresses_unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  async signAndSubmitTx(txProps: any) {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }

    try {
      const txInit = await this.wallet.initializeTx(txProps);
      const finalizedTx = await this.wallet.finalizeTx({ tx: txInit });
      return await this.wallet.submitTx(finalizedTx);
    } catch (error) {
      if (error?.message?.includes("insufficient")) {
        throw new Error("Insufficient funds for transaction");
      }
      if (error?.message?.includes("network")) {
        throw new Error("Network error. Please try again");
      }
      throw error;
    }
  }

  /**
   * Creates TxBuilder for building transactions
   * Direct access to BaseWallet method
   */
  createTxBuilder() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet.createTxBuilder();
  }

  get syncStatus$() {
    if (!this.wallet) {
      throw new Error("Wallet not initialized");
    }
    return this.wallet.syncStatus.isSettled$;
  }

  /**
   * lace-style: cleanup method for proper resource management.
   * Always attempts shutdown/close; dispose latch flips only once.
   */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.attached = false;
    this.revokeManager?.();
    markCardanoRuntimeDisposed(this.runtimeInstanceId);
    this.disposeProviders?.();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    for (const [event, listener] of this.wsListeners.splice(0)) {
      if (this.wsProvider?.off) this.wsProvider.off(event, listener);
      else this.wsProvider?.removeListener?.(event, listener);
    }
    // Shutdown and transport cleanup are independent: either may throw.
    try {
      this.wallet?.shutdown?.();
    } catch (error) {
      console.warn("Error shutting down wallet:", error);
    }
    try {
      const closing = this.wsProvider?.close?.();
      if (closing?.catch)
        closing.catch((error: any) =>
          console.warn("Error closing WebSocket:", error)
        );
    } catch (error) {
      console.warn("Error closing WebSocket:", error);
    }
  }

  /**
   * Initializes transaction with given parameters
   * Direct access to BaseWallet method
   */
  async initializeTx(txProps: any) {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return await this.wallet.initializeTx(txProps);
  }

  /**
   * Finalizes and signs transaction
   * Direct access to BaseWallet method
   */
  async finalizeTx(params: { tx: any }) {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return await this.wallet.finalizeTx(params);
  }

  /**
   * Submits signed transaction to network
   * Direct access to BaseWallet method
   */
  /** Reconstruct the exact fixed Send ADA builder context using installed SDK APIs. */
  async inspectSendSigningSnapshot(tx: any) {
    const inspection = await tx.inspect();
    const { Serialization } = await import("@cardano-sdk/core");
    const { util } = await loadKeyManagement();
    const bodyCbor = Serialization.TransactionBody.fromCore(
      inspection.body
    ).toCbor();
    const body = Serialization.TransactionBody.fromCbor(bodyCbor);
    const knownAddresses = structuredClone(inspection.ownAddresses);
    const txInKeyPathMap = await util.createTxInKeyPathMap(
      body.toCore(),
      knownAddresses,
      this.wallet.util
    );
    return Object.freeze({
      bodyCbor,
      bodyHash: body.hash(),
      contextJson: signingContextJson({
        handleResolutions: structuredClone(inspection.handleResolutions),
        knownAddresses,
        txInKeyPathMap,
      }),
      optionsJson: signingContextJson({
        extraSigners: undefined,
        stubSign: false,
      }),
    });
  }

  /** Parse and verify the actual SDK result before it receives any submit authority. */
  async validateSendSignedTransaction(
    cbor: string,
    expectedBodyCbor: string
  ): Promise<{ txId: Cardano.TransactionId; cbor: Serialization.TxCBOR }> {
    const { Serialization } = await import("@cardano-sdk/core");
    const crypto = await import("@cardano-sdk/crypto");
    const parsed = Serialization.Transaction.fromCbor(
      Serialization.TxCBOR(cbor)
    );
    if (
      parsed.body().toCbor() !== expectedBodyCbor ||
      parsed.isValid() === false
    )
      throw new Error("Cardano signed body mismatch");
    if (
      Cardano.computeAuxiliaryDataHash(parsed.auxiliaryData()?.toCore()) !==
      parsed.body().toCore().auxiliaryDataHash
    )
      throw new Error("Cardano signed auxiliary data mismatch");
    const signatures = parsed.witnessSet().toCore().signatures;
    if (!signatures?.size) throw new Error("Cardano signed witnesses missing");
    const expected = await this.#keyAgent.derivePublicKey({
      role: 0,
      index: 0,
    });
    if (!signatures.has(crypto.Ed25519PublicKeyHex(expected)))
      throw new Error("Cardano selected account witness missing");
    for (const [key, signature] of signatures) {
      if (
        !(await crypto.Ed25519PublicKey.fromHex(key).verify(
          crypto.Ed25519Signature.fromHex(signature),
          parsed.getId()
        ))
      )
        throw new Error("Cardano invalid transaction witness");
    }
    return { txId: parsed.getId(), cbor: parsed.toCbor() };
  }

  async submitTx(signedTx: any) {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return await this.wallet.submitTx(signedTx);
  }

  /**
   * Checks if wallet is initialized and available for transactions
   */
  hasWallet(): boolean {
    return !!this.wallet;
  }

  getRuntimeStatus(): CardanoRuntimeStatus {
    return this.runtimeStatus;
  }

  /**
   * Gets current blockchain tip
   * Needed for setting validity interval
   */
  get tip$() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet.tip$;
  }

  /**
   * Gets protocol parameters
   * Needed for minAdaRequired validation
   */
  get protocolParameters$() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet.protocolParameters$;
  }

  /**
   * Gets wallet UTXO
   */
  get utxo() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet.utxo;
  }

  /**
   * Gets wallet addresses
   */
  get addresses$() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet.addresses$;
  }

  /**
   * Gets base wallet for access to ObservableWallet API
   * Needed for integration with functions from Lace wallet/lib
   */
  getWallet() {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    return this.wallet;
  }

  /**
   * Returns ChainHistoryProvider used by the wallet.
   * This is required for lace-style tx history loading and input resolution.
   */
  getChainHistoryProvider() {
    if (!this.chainHistoryProvider) {
      throw new Error(
        "Chain history provider unavailable without Blockfrost API key"
      );
    }
    return this.chainHistoryProvider;
  }

  /** Convert string-keyed asset map to SDK AssetId map (lace buildTransactionProps contract). */
  private toSdkAssetMap(
    assets: Map<string, string>
  ): Map<Cardano.AssetId, string> {
    const map = new Map<Cardano.AssetId, string>();
    for (const [id, amount] of assets) {
      map.set(Cardano.AssetId(id), amount);
    }
    return map;
  }

  /**
   * Shared path: build recipient output(s), run validateOutputs — same as buildSendTransaction.
   * Single source of truth for minimumCoin / coinMissing vs SDK.
   */
  private async prepareSendTransactionValidatedOutputs(params: {
    to: string;
    amount: string;
    memo?: string;
    assets?: Map<string, string>;
  }) {
    if (!params.to || typeof params.to !== "string") {
      throw new Error(`Invalid recipient address: ${params.to}`);
    }

    const parsedAddress = Cardano.Address.fromString(params.to);
    if (!parsedAddress) {
      throw new Error(
        `Invalid Cardano address format: Unable to parse recipient address`
      );
    }

    let paymentAddress: Cardano.PaymentAddress;
    try {
      paymentAddress = Cardano.PaymentAddress(params.to);
    } catch (parseError: any) {
      throw new Error(
        `Invalid Cardano address format: ${parseError?.message || parseError}`
      );
    }
    const currentChain = this.#keyAgent?.chainId;
    if (!currentChain) {
      throw new Error("network_context_missing");
    }
    const recipientNetworkId = parsedAddress.getNetworkId();
    const senderIsMainnet =
      currentChain.networkMagic === Cardano.NetworkMagics.Mainnet;
    const recipientIsMainnet = recipientNetworkId === Cardano.NetworkId.Mainnet;
    if (senderIsMainnet !== recipientIsMainnet) {
      throw new Error("recipient_network_mismatch");
    }

    const { createWalletUtil } = await loadWalletSdk();
    const { buildTransactionProps } = await import(
      "./wallet/lib/build-transaction-props"
    );

    const sdkAssets =
      params.assets && params.assets.size > 0
        ? this.toSdkAssetMap(params.assets)
        : undefined;

    const outputsMap = new Map([
      [
        "output1",
        {
          address: paymentAddress,
          value: {
            coins: params.amount,
            assets: sdkAssets,
          },
        },
      ],
    ]);

    const partialTxProps = buildTransactionProps({
      outputsMap,
      metadata: params.memo,
    });

    if (!partialTxProps.outputs) {
      throw new Error("Transaction outputs are undefined");
    }

    const coinsBefore = [...partialTxProps.outputs].reduce(
      (sum, out) => sum + (out.value?.coins ?? BigInt(0)),
      BigInt(0)
    );

    const util = createWalletUtil(this.wallet);
    const minimumCoinQuantities = await util.validateOutputs(
      partialTxProps.outputs
    );

    return {
      minimumCoinQuantities,
      outputs: partialTxProps.outputs,
      coinsBefore,
      sdkAssets,
      partialTxProps,
    };
  }

  private async buildSendTransactionFromPrepared(
    prepared: Awaited<
      ReturnType<CardanoWalletManager["prepareSendTransactionValidatedOutputs"]>
    >
  ) {
    const { setMissingCoins } = await import("./wallet/lib/set-missing-coins");
    const { TX } = await import("./config");

    const outputsWithMissingCoins = setMissingCoins(
      prepared.minimumCoinQuantities,
      prepared.outputs
    );

    if (!outputsWithMissingCoins.outputs) {
      throw new Error("Outputs with missing coins are undefined");
    }

    const coinsAfter = [...outputsWithMissingCoins.outputs].reduce(
      (sum, out) => sum + (out.value?.coins ?? BigInt(0)),
      BigInt(0)
    );
    const minAdaForTokens =
      coinsAfter > prepared.coinsBefore
        ? (coinsAfter - prepared.coinsBefore).toString()
        : "0";

    const txBuilder = this.createTxBuilder();
    const tip = (await firstValueFrom(this.tip$)) as { slot: number };

    txBuilder.setValidityInterval({
      invalidHereafter: Cardano.Slot(tip.slot + TX.invalid_hereafter),
    });

    outputsWithMissingCoins.outputs.forEach((output) =>
      txBuilder.addOutput(output)
    );

    if (prepared.partialTxProps?.auxiliaryData?.blob) {
      txBuilder.metadata(prepared.partialTxProps.auxiliaryData.blob);
    }

    const tx = txBuilder.build();
    const inspection = await tx.inspect();
    const fee = inspection?.inputSelection?.fee;

    if (!fee) {
      throw new Error("Transaction inspection failed: no inputSelection");
    }

    return { tx, fee: fee.toString(), minAdaForTokens };
  }

  async buildSendAdaTxDraftOutcome(params: {
    to: string;
    amount: string;
    memo?: string;
    assets?: Map<string, string>;
  }): Promise<
    | {
        kind: "minimum_violation";
        minimumOutputLovelace: string;
        coinMissingLovelace: string;
      }
    | {
        kind: "draft";
        tx: any;
        fee: string;
        total: string;
        minAdaForTokens: string;
      }
  > {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }

    const prepared = await this.prepareSendTransactionValidatedOutputs(params);
    if (!prepared.sdkAssets) {
      const outputEntry = [...prepared.outputs][0];
      const validation = outputEntry
        ? prepared.minimumCoinQuantities.get(outputEntry)
        : undefined;
      if (validation && validation.coinMissing > BigInt(0)) {
        return {
          kind: "minimum_violation",
          minimumOutputLovelace: validation.minimumCoin.toString(),
          coinMissingLovelace: validation.coinMissing.toString(),
        };
      }
    }

    const built = await this.buildSendTransactionFromPrepared(prepared);
    const total = (
      BigInt(params.amount) +
      BigInt(built.fee) +
      BigInt(built.minAdaForTokens)
    ).toString();
    return {
      kind: "draft",
      tx: built.tx,
      fee: built.fee,
      total,
      minAdaForTokens: built.minAdaForTokens,
    };
  }

  private async buildSendTransaction(params: {
    to: string;
    amount: string;
    memo?: string;
    assets?: Map<string, string>;
  }) {
    const outcome = await this.buildSendAdaTxDraftOutcome(params);
    if (outcome.kind === "minimum_violation") {
      throw new Error(
        `Amount too small: minimum output value is ${outcome.minimumOutputLovelace} lovelace (protocol minimum for this output). Please send at least ${outcome.minimumOutputLovelace} lovelace.`
      );
    }
    return {
      tx: outcome.tx,
      fee: outcome.fee,
      minAdaForTokens: outcome.minAdaForTokens,
    };
  }

  async buildSendAdaTx(params: {
    to: string;
    amount: string;
    memo?: string;
    assets?: Map<string, string>;
  }): Promise<{
    tx: any;
    fee: string;
    total: string;
    minAdaForTokens: string;
  }> {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }
    const { tx, fee, minAdaForTokens } = await this.buildSendTransaction(
      params
    );
    const total = (
      BigInt(params.amount) +
      BigInt(fee) +
      BigInt(minAdaForTokens)
    ).toString();
    return { tx, fee, total, minAdaForTokens };
  }

  /**
   * Legacy estimate path retained for backward compatibility.
   * Background service estimate flow is unified via buildSendAdaTxDraftOutcome.
   */
  async estimateSendAda(params: {
    to: string;
    amount: string;
    memo?: string;
    assets?: Map<string, string>;
  }): Promise<{ fee: string; total: string; minAdaForTokens?: string }> {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }

    const { fee, total, minAdaForTokens } = await this.buildSendAdaTx(params);

    return {
      fee,
      total,
      minAdaForTokens,
    };
  }

  async sendAda(params: {
    to: string;
    amount: string; // in lovelaces (1 ADA = 1,000,000 lovelaces)
    memo?: string;
    assets?: Map<string, string>;
  }): Promise<string> {
    if (!this.wallet) {
      throw new Error(
        "Transaction features unavailable without Blockfrost API key"
      );
    }

    try {
      const { tx: builtTx } = await this.buildSendTransaction(params);
      const { submitTx } = await import("./api/extension");

      const signedTx = (await builtTx.sign()).cbor;
      const txId = await submitTx(signedTx, this);

      if (txId === undefined) {
        throw new Error("Transaction submission returned no transaction ID");
      }
      return txId;
    } catch (error: any) {
      const errorMessage =
        error?.message || error?.toString() || "Unknown error";

      if (
        errorMessage.includes("insufficient") ||
        errorMessage.includes("UTxO Balance Insufficient")
      ) {
        throw new Error("Insufficient funds for transaction");
      }
      if (
        errorMessage.includes("network") ||
        errorMessage.includes("timeout")
      ) {
        throw new Error("Network error. Please try again");
      }
      if (
        errorMessage.includes("Mock wallet") ||
        errorMessage.includes("subscribe")
      ) {
        throw new Error(
          "Transaction sending requires a full wallet with Blockfrost API key. Please configure Blockfrost API key."
        );
      }

      throw new Error(errorMessage);
    }
  }

  // Key agent access for CardanoKeyRing
  getKeyAgent(): CardanoPublicKeyCapability {
    return this.#keyAgent;
  }
}
