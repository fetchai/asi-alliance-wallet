import {
  PlainObject,
  Vault,
  VaultService,
  VaultTransitionSections,
  VaultOperationRevokedAfterCommitError,
  VaultRemovalCallbacksAfterCommitError,
} from "../vault";
import {
  canonical,
  persistenceHash,
  isHex,
  RecoveryRequiredError,
} from "../vault/persistence";
import {
  readReleasedWallets,
  releasedFingerprint,
  releasedSelectionIndex,
} from "./legacy/migration";
import {
  BIP44HDPath,
  ExportedKeyRingVault,
  ExtendedKey,
  KeyInfo,
  KeyRing,
  KeyRingStatus,
  KeyRingIdentityTransition,
  AccountSwitchRequest,
  AccountSwitchCompletion,
} from "./types";
import { Env, MessageRequester, WEBPAGE_PORT } from "@keplr-wallet/router";
import {
  PubKeyBitcoinCompatible,
  PubKeySecp256k1,
  PubKeyStarknet,
} from "@keplr-wallet/crypto";
import { ChainsService } from "../chains";
import { PREFERRED_DEFAULT_CHAIN_ID } from "../chains/default-chain";
import { action, autorun, makeObservable, observable } from "mobx";
import { KVStore, RegisteredChainFamily } from "@keplr-wallet/common";
import { Bech32Address, ChainIdHelper } from "@keplr-wallet/cosmos";
import { InteractionService } from "../interaction";
import {
  ChainInfo,
  ModularChainInfo,
  SignPsbtOptions,
} from "@keplr-wallet/types";
import { Buffer } from "buffer/";
import * as Legacy from "./legacy";
import { ChainsUIForegroundService, ChainsUIService } from "../chains-ui";
import { MultiAccounts } from "../keyring-keystone";
import { AnalyticsService } from "../analytics";
import { Primitive } from "utility-types";
import { runIfOnlyAppStart } from "../utils";
import { Network as BitcoinNetwork, Psbt } from "bitcoinjs-lib";
import { DEFAULT_BIP44_PURPOSE } from "./constants";
import { Buffer as NodeBuffer } from "buffer";
import { Descriptor } from "../keyring-bitcoin";
import { SwitchAccountMsg } from "./messages";
import { PermissionService } from "../permission";
import { CardanoVaultAdapter, cardanoMetadata } from "../cardano";
import {
  PublicAddressCache,
  PublicAddressIdentity,
} from "./public-address-cache";
import type { NetworkAuthoritySnapshot } from "../chains/authority";
import { LedgerApp, LedgerService } from "../ledger";

export class KeyRingIdentityPublicationAfterCommitError extends Error {
  readonly committed = true;
  constructor(readonly generation: number, readonly cause: unknown) {
    super("Wallet identity committed, but its notification failed");
  }
}

type PendingAccountSwitch = {
  request: AccountSwitchRequest;
  env: Env;
  state: "waiting" | "committing" | "committed";
  assertCurrent: (ownRevision?: number) => void;
  assertTarget: () => void;
  resolveTarget: () => Promise<string>;
  cancel: () => void;
  complete: () => void;
  fail: (error: Error) => void;
};

export class KeyRingService {
  readonly cardano: CardanoVaultAdapter;
  readonly publicAddressCache: PublicAddressCache;
  protected _needMigration = false;
  protected _isMigrating = false;

  private accountSwitchResolver?: (
    chainId: string,
    vaultIds: string[]
  ) => Promise<import("../keyring-cosmos/messages").VaultKeyResponses>;
  private readonly pendingAccountSwitches = new Map<
    string,
    PendingAccountSwitch
  >();

  setAccountSwitchResolver(
    resolver: NonNullable<KeyRingService["accountSwitchResolver"]>
  ): void {
    if (this.accountSwitchResolver)
      throw new Error("Account resolver already installed");
    this.accountSwitchResolver = resolver;
  }

  private revokeWaitingAccountSwitches(): void {
    for (const pending of this.pendingAccountSwitches.values()) {
      if (pending.state === "waiting") pending.cancel();
    }
  }

  private identityTail: Promise<unknown> = Promise.resolve();
  @observable private _identityRevision = 0;
  private readonly identityHandlers = new Set<
    (event: KeyRingIdentityTransition) => void
  >();

  get identityRevision(): number {
    return this._identityRevision;
  }
  addIdentityTransitionHandler(
    handler: (event: KeyRingIdentityTransition) => void
  ): () => void {
    this.identityHandlers.add(handler);
    return () => this.identityHandlers.delete(handler);
  }

  // key: {bech32_prefix}/{hex}
  protected cacheKeySearchHexToBech32 = new Map<string, string>();

  constructor(
    protected readonly kvStore: KVStore,
    protected readonly migrations: {
      readonly kvStore: KVStore;
      readonly commonCrypto: Legacy.CommonCrypto;
      readonly chainsUIService: ChainsUIService;
      readonly getDisabledChainIdentifiers: () => Promise<string[]>;
    },
    protected readonly eventMsgRequester: MessageRequester,
    protected readonly chainsService: ChainsService,
    protected readonly chainsUIService: ChainsUIService,
    protected readonly interactionService: InteractionService,
    protected readonly vaultService: VaultService,
    protected readonly analyticsService: AnalyticsService,
    protected readonly permissionService: PermissionService,
    protected readonly keyRings: KeyRing[]
  ) {
    this.cardano = new CardanoVaultAdapter(vaultService, (chainId) => {
      const registered = chainsService.resolveRegisteredChainFamily(chainId);
      return registered?.family === "cardano"
        ? registered.chainInfo.cosmos
        : undefined;
    });
    this.publicAddressCache = new PublicAddressCache(kvStore);
    vaultService.addSessionTransitionHandler((event) => {
      this.revokeWaitingAccountSwitches();
      // Nonfinal deletion revokes restart sessions but retained wallets remain
      // lawful public-cache owners. The removal callback prunes only that ID.
      if (event.reason !== "delete")
        this.publicAddressCache.invalidateSession();
    });
    vaultService.addVaultRemovedHandler((_type, vaultId) => {
      this.publicAddressCache.remove(vaultId);
    });
    this.addIdentityTransitionHandler((event) => {
      if (event.phase === "begin") this.revokeWaitingAccountSwitches();
    });
    makeObservable(this);
  }

  async init(): Promise<void> {
    if (!this.vaultService.isLocked) await this.cardano.refreshCapabilities();
    const source = await this.migrations.kvStore.get<unknown>(
      "key-multi-store"
    );
    const selected = await this.migrations.kvStore.get<unknown>("key-store");
    if (source != null && (!Array.isArray(source) || source.length > 0)) {
      const wallets = readReleasedWallets(source);
      releasedSelectionIndex(wallets, selected);
      this._needMigration =
        !this.vaultService.persistenceSections.migration.complete;
      if (
        this._needMigration &&
        this.getKeyRingVaults().length &&
        !Object.keys(this.vaultService.persistenceSections.migration.mapping)
          .length
      )
        throw new Error(
          "Unverifiable upstream partial migration; preserved for recovery"
        );
    } else if (selected != null) {
      throw new Error("Torn upstream legacy selection; preserved for recovery");
    }

    // service worker가 active 상태가 되는 경우라면
    // 첫번째 autorun에서 analytics는 무시되어야한다.
    let isStarted = false;
    await runIfOnlyAppStart("analytics/keyring-service", async () => {
      isStarted = true;
    });
    let autorunFirst = true;
    autorun(() => {
      const vaults = this.getKeyRingVaults();
      const numPerTypes: Record<string, number> = {};
      for (const vault of vaults) {
        let type = vault.insensitive["keyRingType"] as string;
        if (type === "private-key") {
          const meta = vault.insensitive["keyRingMeta"] as PlainObject;
          if (meta["web3Auth"] && (meta["web3Auth"] as any)["type"]) {
            type = "web3_auth_" + (meta["web3Auth"] as any)["type"];
          }
        }

        if (type) {
          type = "keyring_" + type + "_num";

          if (!numPerTypes[type]) {
            numPerTypes[type] = 0;
          }
          numPerTypes[type] += 1;
        }
      }

      if (isStarted || !autorunFirst) {
        this.analyticsService.logEvent("user_properties", {
          keyring_num: vaults.length,
          ...numPerTypes,
        });
      }

      autorunFirst = false;
    });
  }

  lockKeyRing(): Promise<void> {
    return this.vaultService.lock();
  }

  async ensureUnlockInteractive(env: Env): Promise<void> {
    if (this.vaultService.isLocked && this.keyRingStatus === "locked") {
      await this.interactionService.waitApproveV2(
        env,
        "/unlock",
        "unlock",
        {},
        () => {
          // noop
        }
      );
    }
  }

  get needMigration(): boolean {
    return this._needMigration;
  }

  get isMigrating(): boolean {
    return this._isMigrating;
  }

  async unlockKeyRing(password: string): Promise<void> {
    if (this._needMigration) {
      await this.migrate(password);
      return;
    }
    await this.vaultService.unlock(password);
    await this.cardano.refreshCapabilities();
  }

  async checkLegacyKeyRingPassword(password: string): Promise<void> {
    const guard = this.captureLegacyOperationGuard(true);
    if (!this._needMigration) {
      throw new Error("Migration is not needed");
    }

    const multiKeyStore = await this.migrations.kvStore.get<Legacy.KeyStore[]>(
      "key-multi-store"
    );
    guard();
    if (!multiKeyStore || multiKeyStore.length === 0) {
      throw new Error("No key store to migrate");
    }

    const source = canonical(multiKeyStore);
    // Derive from a stable snapshot, never from mutable KV object references.
    const plaintext = await Legacy.Crypto.decrypt(
      this.migrations.commonCrypto,
      (JSON.parse(source) as Legacy.KeyStore[])[0],
      password
    );
    try {
      guard();
      const current = await this.migrations.kvStore.get("key-multi-store");
      guard();
      if (canonical(current ?? null) !== source)
        throw new Error("Legacy source changed");
    } finally {
      plaintext.fill(0);
    }
  }

  async getLegacyKeyringInfos(): Promise<Legacy.KeyStore[] | undefined> {
    const multiKeyStore = await this.migrations.kvStore.get<Legacy.KeyStore[]>(
      "key-multi-store"
    );

    return multiKeyStore;
  }

  async showSensitiveLegacyKeyringData(
    index: string,
    password: string
  ): Promise<string> {
    const guard = this.captureLegacyOperationGuard(false);
    const original = await this.migrations.kvStore.get<Legacy.KeyStore[]>(
      "key-multi-store"
    );
    guard();

    if (!original) {
      throw new Error("No key store");
    }
    const source = canonical(original);
    const multiKeyStore = JSON.parse(source) as Legacy.KeyStore[];

    const keyIndex = multiKeyStore.findIndex(
      (keyStore) => keyStore.meta?.["__id__"] === index
    );

    if (keyIndex < 0) {
      throw new Error("Key not found");
    }

    const plaintext = await Legacy.Crypto.decrypt(
      this.migrations.commonCrypto,
      multiKeyStore[keyIndex],
      password
    );
    try {
      guard();
      const current = await this.migrations.kvStore.get("key-multi-store");
      guard();
      if (canonical(current ?? null) !== source)
        throw new Error("Legacy source changed");
      return Buffer.from(plaintext).toString();
    } finally {
      plaintext.fill(0);
    }
  }

  /** Locked-compatible continuation fence; VaultService remains the session owner. */
  private captureLegacyOperationGuard(requireMigration: boolean): () => void {
    const epoch = this.vaultService.vaultSessionEpoch;
    const identity = this.identityRevision;
    return () => {
      if (
        this.vaultService.vaultSessionEpoch !== epoch ||
        this.identityRevision !== identity ||
        (requireMigration && !this._needMigration)
      )
        throw new Error("Legacy operation revoked");
    };
  }

  /** FIFO identity commands; continuation after rejection cannot resurrect a stale selection. */
  private identityCommand<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.identityTail.then(operation);
    this.identityTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private transitionSelection(
    previous: VaultTransitionSections,
    id: string | null
  ): VaultTransitionSections {
    return { ...previous, selectedVaultId: id };
  }

  @action
  private async publishIdentity<T>(
    reason: KeyRingIdentityTransition["reason"],
    operation: () => Promise<T>
  ): Promise<T> {
    const revision = ++this._identityRevision;
    const notify = (phase: KeyRingIdentityTransition["phase"]) => {
      const event: KeyRingIdentityTransition = {
        reason,
        phase,
        revision,
        generation: this.vaultService.persistenceGeneration,
        selectedVaultId: this.vaultService.persistenceSections.selectedVaultId,
      };
      for (const handler of Array.from(this.identityHandlers)) handler(event);
    };
    // Lifecycle subscribers synchronously revoke before the first command await.
    notify("begin");
    let failed = false;
    let completed = false;
    let knownCommitted = false;
    try {
      const result = await operation();
      completed = true;
      return result;
    } catch (error) {
      failed = true;
      knownCommitted =
        error instanceof VaultOperationRevokedAfterCommitError ||
        error instanceof VaultRemovalCallbacksAfterCommitError;
      throw error;
    } finally {
      const committed = completed || knownCommitted;
      try {
        notify(committed ? "committed" : "failed");
        if (committed)
          this.interactionService.dispatchEvent(
            WEBPAGE_PORT,
            "keystore-changed",
            {}
          );
      } catch (error) {
        // Preserve an original typed post-commit outcome; notification failure cannot imply rollback.
        if (!failed && committed)
          throw new KeyRingIdentityPublicationAfterCommitError(
            this.vaultService.persistenceGeneration,
            error
          );
        console.warn("Wallet identity notification failed", error);
      }
    }
  }

  protected async migrate(password: string): Promise<void> {
    if (!this._needMigration) throw new Error("Migration is not needed");
    if (this._isMigrating) throw new Error("Migration is already in progress");
    const entryGuard = this.captureLegacyOperationGuard(true);
    this._isMigrating = true;
    try {
      await this.identityCommand(async () => {
        entryGuard();
        const source = await this.migrations.kvStore.get<unknown>(
          "key-multi-store"
        );
        entryGuard();
        // Validate before cloning so malformed released sources keep their errors.
        readReleasedWallets(source);
        const sourceSnapshot = canonical(source);
        const wallets = readReleasedWallets(JSON.parse(sourceSnapshot));
        const selected = await this.migrations.kvStore.get<unknown>(
          "key-store"
        );
        entryGuard();
        const selectedSnapshot = canonical(selected ?? null);
        const selectedIndex = releasedSelectionIndex(wallets, selected);
        const disabledSource =
          await this.migrations.getDisabledChainIdentifiers();
        entryGuard();
        if (
          !Array.isArray(disabledSource) ||
          disabledSource.some((id) => typeof id !== "string")
        )
          throw new Error(
            "Malformed upstream disabled networks; preserved for recovery"
          );
        const disabled = [...disabledSource];
        const disabledSnapshot = canonical(disabled);
        const revalidateSource = async (guard: () => void) => {
          guard();
          const currentSource = await this.migrations.kvStore.get(
            "key-multi-store"
          );
          guard();
          const currentSelected = await this.migrations.kvStore.get(
            "key-store"
          );
          guard();
          const currentDisabled =
            await this.migrations.getDisabledChainIdentifiers();
          guard();
          if (
            canonical(currentSource ?? null) !== sourceSnapshot ||
            canonical(currentSelected ?? null) !== selectedSnapshot ||
            canonical(currentDisabled) !== disabledSnapshot
          )
            throw new Error(
              "Upstream migration source changed; preserved for recovery"
            );
        };
        const sourceHash = persistenceHash({
          wallets,
          selected: selected ?? null,
          disabled,
        });
        const keys = wallets.map(
          (wallet, index) =>
            `released/${sourceHash}/${index}/${releasedFingerprint(wallet)}`
        );
        const old = this.vaultService.persistenceSections.migration;
        if (old.complete) {
          this._needMigration = false;
          return;
        }
        if (this.getKeyRingVaults().length || Object.keys(old.mapping).length)
          throw new Error(
            "Unverifiable upstream partial migration; preserved for recovery"
          );
        const entries: { insensitive: PlainObject; sensitive: PlainObject }[] =
          [];
        const enabled: string[][] = [];
        for (const wallet of wallets) {
          entryGuard();
          const plaintext = await Legacy.Crypto.decrypt(
            this.migrations.commonCrypto,
            wallet,
            password
          );
          let text: string;
          try {
            entryGuard();
            text = Buffer.from(plaintext).toString();
          } finally {
            plaintext.fill(0);
          }
          const path = wallet.bip44HDPath ?? {
            account: 0,
            change: 0,
            addressIndex: 0,
          };
          KeyRingService.validateBIP44Path(path);
          let type: string;
          let data: { insensitive: PlainObject; sensitive: PlainObject };
          const meta: PlainObject = {};
          if (wallet.type === undefined || wallet.type === "mnemonic") {
            type = "mnemonic";
            data = await this.getKeyRing(type).createKeyRingVault(text, path);
            entryGuard();
            // Keep valid overrides for networks absent from the current registry, too.
            for (const [identifier, coin] of Object.entries(
              wallet.coinTypeForChain ?? {}
            ))
              data.insensitive[`keyRing-${identifier}-coinType`] = coin;
            for (const chain of this.chainsService.getChainInfos()) {
              const identifier = ChainIdHelper.parse(chain.chainId).identifier;
              const override = wallet.coinTypeForChain?.[identifier];
              if (override != null) {
                if (
                  !Number.isSafeInteger(override) ||
                  override < 0 ||
                  (chain.bip44.coinType !== override &&
                    !(chain.alternativeBIP44s ?? []).some(
                      (item) => item.coinType === override
                    ))
                )
                  throw new Error(
                    "Unsupported upstream coin override; preserved for recovery"
                  );
                data.insensitive[`keyRing-${identifier}-coinType`] = override;
              } else if (!(chain.alternativeBIP44s ?? []).length)
                data.insensitive[`keyRing-${identifier}-coinType`] =
                  chain.bip44.coinType;
            }
          } else if (wallet.type === "privateKey") {
            type = "private-key";
            if (!isHex(text, 32))
              throw new Error(
                "Invalid upstream private key; preserved for recovery"
              );
            data = await this.getKeyRing(type).createKeyRingVault(
              Buffer.from(text, "hex")
            );
            entryGuard();
            if (wallet.meta?.["email"])
              meta["web3Auth"] = {
                email: wallet.meta["email"],
                type: wallet.meta["socialType"] || "google",
              };
          } else {
            type = "ledger";
            let pubkeys: Record<string, string>;
            if (isHex(text)) pubkeys = { cosmos: text };
            else {
              pubkeys = JSON.parse(text);
              if (
                !pubkeys ||
                typeof pubkeys !== "object" ||
                Array.isArray(pubkeys) ||
                !pubkeys["cosmos"] ||
                Object.keys(pubkeys).some(
                  (key) => !["cosmos", "ethereum"].includes(key)
                )
              )
                throw new Error(
                  "Unknown upstream Ledger payload; preserved for recovery"
                );
            }
            for (const key of Object.values(pubkeys)) {
              if (!isHex(key))
                throw new Error(
                  "Invalid upstream Ledger public key; preserved for recovery"
                );
              new PubKeySecp256k1(Buffer.from(key, "hex"));
            }
            const app =
              wallet.meta?.["__ledger__cosmos_app_like__"] === "Terra"
                ? "Terra"
                : "Cosmos";
            data = await this.getKeyRing(type).createKeyRingVault(
              Buffer.from(pubkeys["cosmos"], "hex"),
              app,
              path
            );
            entryGuard();
            if (pubkeys["ethereum"])
              data.insensitive["Ethereum"] = { pubKey: pubkeys["ethereum"] };
          }
          entryGuard();
          entries.push({
            insensitive: {
              ...data.insensitive,
              keyRingType: type,
              cardano: cardanoMetadata(type, data.sensitive),
              keyRingName: wallet.meta?.["name"] ?? "Keplr Account",
              keyRingMeta: meta,
            },
            sensitive: data.sensitive,
          });
          enabled.push(
            this.chainsService
              .getChainInfos()
              .filter((chain) => {
                const identifier = ChainIdHelper.parse(
                  chain.chainId
                ).identifier;
                if (disabled.includes(identifier)) return false;
                if (type === "mnemonic")
                  return (
                    data.insensitive[`keyRing-${identifier}-coinType`] != null
                  );
                return (
                  type !== "ledger" ||
                  !KeyRingService.isEthermintLike(chain) ||
                  data.insensitive["Ethereum"] != null
                );
              })
              .map((chain) => ChainIdHelper.parse(chain.chainId).identifier)
          );
        }
        // Validate/decrypt the whole source before even signup. Original slots and boolean markers remain untouched.
        await revalidateSource(entryGuard);
        entryGuard();
        if (this.vaultService.isSignedUp) {
          if (this.vaultService.isLocked)
            await this.vaultService.unlock(password);
          else {
            await this.vaultService.checkUserPassword(password);
            entryGuard();
          }
        } else await this.vaultService.signUp(password);
        // A lawful signup/unlock advances the epoch itself. Its own commit guards
        // cover that transition; subsequent awaits use the resulting vault guard.
        const vaultGuard = this.vaultService.captureOperationGuard();
        const sessionGuard = this.captureLegacyOperationGuard(true);
        const guard = () => {
          vaultGuard();
          sessionGuard();
        };
        await revalidateSource(guard);
        guard();
        try {
          await this.publishIdentity("migration", () =>
            this.vaultService.addVaults("keyRing", entries, (previous, ids) => {
              if (
                previous.migration.complete ||
                Object.keys(previous.migration.mapping).length
              )
                throw new Error("Migration identity changed");
              return this.transitionSelection(
                {
                  ...previous,
                  migration: {
                    version: 1,
                    complete: true,
                    mapping: Object.fromEntries(
                      keys.map((key, index) => [key, ids[index]])
                    ),
                  },
                  enabledChains: {
                    ...previous.enabledChains,
                    ...Object.fromEntries(
                      ids.map((id, index) => [id, enabled[index]])
                    ),
                  },
                },
                ids[selectedIndex]
              );
            })
          );
        } finally {
          if (this.vaultService.persistenceSections.migration.complete)
            this._needMigration = false;
        }
      });
    } finally {
      this._isMigrating = false;
    }
  }

  private compatibleFallback(
    chainId: string,
    vaultId: string
  ): string | undefined {
    return this.compatibleFallbackForCapability(
      chainId,
      this.cardano.capability(vaultId)
    );
  }

  private compatibleFallbackForCapability(
    chainId: string,
    capability: unknown
  ): string | undefined {
    if (
      this.chainsService.resolveRegisteredChainFamily(chainId)?.family !==
        "cardano" ||
      capability !== "unsupported"
    )
      return;
    const candidates = this.chainsService
      .getModularChainInfos()
      .filter(
        (info) =>
          this.chainsService.resolveRegisteredChainFamily(info.chainId)
            ?.family === "cosmos"
      );
    const fallback =
      candidates.find((info) => info.chainId === PREFERRED_DEFAULT_CHAIN_ID) ??
      candidates[0];
    if (!fallback) throw new Error("No compatible registered network");
    return fallback.chainId;
  }

  selectKeyRing(vaultId: string): Promise<void> {
    return this.identityCommand(() =>
      this.publishIdentity("select", async () => {
        if (this._needMigration) throw new Error("Migration is required");
        if (this.vaultService.isLocked) throw new Error("KeyRing is locked");
        const targetGuard = this.capturePublicKeyRead(vaultId);
        const revision = this.identityRevision;
        const session = this.vaultService.vaultSessionEpoch;
        const owner = this.vaultService.persistenceSections.selectedVaultId;
        const assertOwner = () => {
          targetGuard();
          if (
            this.identityRevision !== revision ||
            this.vaultService.vaultSessionEpoch !== session ||
            this.vaultService.persistenceSections.selectedVaultId !== owner
          )
            throw new Error("Wallet selection revoked");
        };
        const projection = await this.chainsService.getNetworkProjection();
        assertOwner();
        const original = projection.selection;
        const fallback = this.compatibleFallback(original.chainId, vaultId);
        let staged: typeof original | undefined;
        try {
          if (fallback) {
            const ack = await this.chainsService.selectChainIfCurrentWithAck(
              fallback,
              original,
              assertOwner
            );
            if (!ack)
              throw new Error("Network changed before wallet selection");
            staged = ack;
            assertOwner();
          }
          await this.chainsService.withNetworkSnapshot(
            staged ?? original,
            async () => {
              assertOwner();
              if (
                fallback &&
                this.chainsService.resolveRegisteredChainFamily(fallback)
                  ?.family !== "cosmos"
              )
                throw new Error("Compatible network registration changed");
              await this.vaultService.updatePersistenceSections((previous) => {
                assertOwner();
                return this.transitionSelection(previous, vaultId);
              });
            }
          );
        } catch (error) {
          const uncertain =
            error instanceof RecoveryRequiredError ||
            error instanceof VaultOperationRevokedAfterCommitError ||
            error instanceof VaultRemovalCallbacksAfterCommitError;
          if (staged && !uncertain) {
            // No same-ID/ABA rollback: both owners must still be this transaction.
            try {
              assertOwner();
              await this.chainsService.selectChainIfCurrentWithAck(
                original.chainId,
                staged,
                assertOwner
              );
            } catch {
              /* Preserve the original failure; later authority is never overwritten. */
            }
          }
          throw error;
        }
      })
    );
  }

  ensureCompatibleAccountNetwork(
    vaultId: string,
    chainId: string,
    networkRevision: number
  ): Promise<void> {
    return this.identityCommand(async () => {
      if (
        this.vaultService.persistenceSections.selectedVaultId !== vaultId ||
        this.keyRingStatus !== "unlocked"
      )
        throw new Error("Compatible network repair owner changed");
      const guard = this.capturePublicKeyRead(vaultId);
      const session = this.vaultService.vaultSessionEpoch;
      const current = (await this.chainsService.getNetworkProjection())
        .selection;
      guard();
      if (
        this.vaultService.vaultSessionEpoch !== session ||
        this.vaultService.persistenceSections.selectedVaultId !== vaultId ||
        current.chainId !== chainId ||
        current.revision !== networkRevision
      )
        throw new Error("Compatible network repair became obsolete");
      const fallback = this.compatibleFallback(chainId, vaultId);
      if (!fallback) return;
      guard();
      if (this.vaultService.vaultSessionEpoch !== session)
        throw new Error("Compatible network repair revoked");
      const assertOwner = () => {
        guard();
        if (
          this.vaultService.vaultSessionEpoch !== session ||
          this.vaultService.persistenceSections.selectedVaultId !== vaultId
        )
          throw new Error("Compatible network repair revoked");
        if (
          this.chainsService.resolveRegisteredChainFamily(fallback)?.family !==
          "cosmos"
        )
          throw new Error("Compatible network registration changed");
      };
      const ack = await this.chainsService.selectChainIfCurrentWithAck(
        fallback,
        { chainId, revision: networkRevision },
        assertOwner
      );
      if (!ack) throw new Error("Compatible network repair became obsolete");
    });
  }

  get keyRingStatus(): KeyRingStatus {
    if (this._needMigration) {
      // If the migration is needed, assume that key ring is locked.
      // Because, the migration starts when key ring would be unlocked.
      return "locked";
    }

    if (
      !this.vaultService.isSignedUp ||
      this.vaultService.getVaults("keyRing").length === 0
    ) {
      return "empty";
    }

    return this.vaultService.isLocked ? "locked" : "unlocked";
  }

  getKeyRingVaults(): Vault[] {
    return this.vaultService.getVaults("keyRing");
  }

  getKeyInfos(): KeyInfo[] {
    return this.getKeyRingVaults().map((vault) => {
      return {
        id: vault.id,
        name: vault.insensitive["keyRingName"] as string,
        type: vault.insensitive["keyRingType"] as string,
        isSelected: this.selectedVaultId === vault.id,
        insensitive: vault.insensitive,
      };
    });
  }

  publicAddressIdentity(
    vaultId: string,
    chainId: string
  ): PublicAddressIdentity {
    const info = this.getKeyInfo(vaultId);
    if (!info) throw new Error("Unknown wallet");
    const path = info.insensitive["bip44Path"];
    const account = path && typeof path === "object" ? path["account"] : 0;
    if (
      typeof account !== "number" ||
      !Number.isSafeInteger(account) ||
      account < 0
    ) {
      throw new Error("Invalid public account identity");
    }
    const metadata = info.insensitive["cardano"];
    const capability =
      metadata && typeof metadata === "object"
        ? metadata["capability"]
        : "unknown";
    return {
      vaultId,
      chainId,
      account,
      derivationVersion: 1,
      keyType: info.type,
      capability: typeof capability === "string" ? capability : "unknown",
    };
  }

  /** Captures public read authority without exposing session or encrypted material. */
  capturePublicKeyRead(vaultId: string): () => void {
    const sessionGuard = this.vaultService.captureOperationGuard();
    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) throw new Error("Unknown wallet");
    const identity = JSON.stringify(vault);
    return () => {
      sessionGuard();
      const current = this.vaultService.getVault("keyRing", vaultId);
      if (!current || JSON.stringify(current) !== identity) {
        throw new Error("Public key read revoked");
      }
    };
  }

  /**
   * Captures the authority a signing request was prepared under: the VaultService
   * session guard plus this key ring's identity revision. VaultService stays the
   * session owner; the revision fences the owning wallet. Any session transition
   * (lock/unlock, restart, delete) or owner change (switch, switch back to the
   * original wallet) revokes the captured authority, even when the final
   * projection looks identical to the one the request started with.
   */
  captureSignRequestAuthority(): () => void {
    const sessionGuard = this.vaultService.captureOperationGuard();
    const revision = this.identityRevision;
    return () => {
      sessionGuard();
      if (this.identityRevision !== revision) throw new Error("wallet_changed");
    };
  }

  getKeyInfo(vaultId: string): KeyInfo | undefined {
    return this.getKeyInfos().find((keyInfo) => keyInfo.id === vaultId);
  }

  // Return selected vault id.
  // If selected vault doesn't exist for unknown reason,
  // try to return first id for key rings.
  // If key rings are empty, throw an error.
  get selectedVaultId(): string {
    const selected = this.vaultService.persistenceSections.selectedVaultId;
    if (selected && this.vaultService.getVault("keyRing", selected))
      return selected;
    const vaults = this.vaultService.getVaults("keyRing");
    if (vaults.length === 0) {
      throw new Error("Key ring is empty");
    }
    return vaults[0].id;
  }

  private requireNonCardanoChain(chainId: string): ModularChainInfo {
    const registered = this.chainsService.resolveRegisteredChainFamily(chainId);
    if (!registered)
      throw new Error("Unregistered or unsupported chain family");
    if (registered.family === "cardano")
      throw new Error("Cardano does not support secp key operations");
    return registered.chainInfo;
  }

  async finalizeKeyCoinType(
    vaultId: string,
    chainId: string,
    coinType: number
  ): Promise<void> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    if ("cosmos" in modularChainInfo) {
      const chainInfo = modularChainInfo.cosmos;
      if (
        chainInfo.bip44.coinType !== coinType &&
        !(chainInfo.alternativeBIP44s ?? []).find(
          (path) => path.coinType === coinType
        )
      ) {
        throw new Error("Coin type is not associated to chain");
      }
    }
    if ("starknet" in modularChainInfo) {
      // TODO: starknet에서는 일단 코인타입을 9004로 고정해서 쓴다.
      //       일단은 임시조치인데 나중에 다른 방식으로 바뀔수도 있다.
      if (coinType !== 9004) {
        throw new Error("Coin type is not associated to chain");
      }
    }
    if ("bitcoin" in modularChainInfo) {
      const chainInfo = modularChainInfo.bitcoin;
      if (chainInfo.bip44.coinType !== coinType) {
        throw new Error("Coin type is not associated to chain");
      }
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    if (
      vault.insensitive["keyRingType"] !== "mnemonic" &&
      vault.insensitive["keyRingType"] !== "keystone"
    ) {
      throw new Error("Key is not needed to be finalized");
    }

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainId).identifier
    }-coinType`;

    if (vault.insensitive[coinTypeTag]) {
      throw new Error("Coin type is already finalized");
    }

    await this.vaultService.patchInsensitiveToVault(
      "keyRing",
      vaultId,
      (latest) => {
        if (
          latest["keyRingType"] !== "mnemonic" &&
          latest["keyRingType"] !== "keystone"
        )
          throw new Error("Key is not needed to be finalized");
        if (latest[coinTypeTag] !== undefined)
          throw new Error("Coin type is already finalized");
        return { ...latest, [coinTypeTag]: coinType };
      }
    );
  }

  needKeyCoinTypeFinalize(vaultId: string, chainId: string): boolean {
    this.requireNonCardanoChain(chainId);
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    if (
      vault.insensitive["keyRingType"] !== "mnemonic" &&
      vault.insensitive["keyRingType"] !== "keystone"
    ) {
      return false;
    }

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainId).identifier
    }-coinType`;

    return vault.insensitive[coinTypeTag] == null;
  }

  private addKeyRingVault(
    insensitive: PlainObject,
    sensitive: PlainObject,
    guard: () => void
  ): Promise<string> {
    return this.identityCommand(() =>
      this.publishIdentity("create", async () => {
        if (this._needMigration) throw new Error("Migration is required");
        guard();
        const metadata = cardanoMetadata(
          String(insensitive["keyRingType"]),
          sensitive
        );
        const revision = this.identityRevision;
        const session = this.vaultService.vaultSessionEpoch;
        const owner = this.vaultService.persistenceSections.selectedVaultId;
        const assertOwner = () => {
          guard();
          if (
            this.identityRevision !== revision ||
            this.vaultService.vaultSessionEpoch !== session ||
            this.vaultService.persistenceSections.selectedVaultId !== owner
          )
            throw new Error("Imported wallet selection revoked");
        };
        const original = (await this.chainsService.getNetworkProjection())
          .selection;
        assertOwner();
        const fallback = this.compatibleFallbackForCapability(
          original.chainId,
          metadata["capability"]
        );
        let staged: typeof original | undefined;
        try {
          if (fallback) {
            const ack = await this.chainsService.selectChainIfCurrentWithAck(
              fallback,
              original,
              assertOwner
            );
            if (!ack)
              throw new Error(
                "Network changed before imported wallet selection"
              );
            staged = ack;
            assertOwner();
          }
          return await this.chainsService.withNetworkSnapshot(
            staged ?? original,
            async () => {
              assertOwner();
              if (
                fallback &&
                this.chainsService.resolveRegisteredChainFamily(fallback)
                  ?.family !== "cosmos"
              )
                throw new Error("Compatible network registration changed");
              return this.vaultService.addVault(
                "keyRing",
                { ...insensitive, cardano: metadata },
                sensitive,
                (previous, id) => {
                  assertOwner();
                  return this.transitionSelection(
                    {
                      ...previous,
                      enabledChains: {
                        ...previous.enabledChains,
                        [id]: this.chainsService
                          .getChainInfos()
                          .filter((chain) => !chain.hideInUI)
                          .map(
                            (chain) =>
                              ChainIdHelper.parse(chain.chainId).identifier
                          ),
                      },
                    },
                    id
                  );
                }
              );
            }
          );
        } catch (error) {
          const uncertain =
            error instanceof RecoveryRequiredError ||
            error instanceof VaultOperationRevokedAfterCommitError ||
            error instanceof VaultRemovalCallbacksAfterCommitError;
          if (staged && !uncertain) {
            try {
              assertOwner();
              await this.chainsService.selectChainIfCurrentWithAck(
                original.chainId,
                staged,
                assertOwner
              );
            } catch {
              /* Later authority or an unknown outcome never permits stale restoration. */
            }
          }
          throw error;
        }
      })
    );
  }

  async createMnemonicKeyRing(
    mnemonic: string,
    bip44Path: BIP44HDPath,
    name: string,
    password?: string,
    meta?: PlainObject
  ): Promise<string> {
    if (!this.vaultService.isSignedUp) {
      if (!password) {
        throw new Error("Must provide password to sign in to vault");
      }

      await this.vaultService.signUp(password);
    }

    KeyRingService.validateBIP44Path(bip44Path);

    const keyRing = this.getKeyRing("mnemonic");
    const operationGuard = this.vaultService.captureOperationGuard();
    const vaultData = await keyRing.createKeyRingVault(mnemonic, bip44Path);
    // Finalize coin type if only one coin type exists.
    const coinTypes: Record<string, number | undefined> = {};
    const chainInfos = this.chainsService.getChainInfos();
    for (const chainInfo of chainInfos) {
      if (
        !chainInfo.alternativeBIP44s ||
        chainInfo.alternativeBIP44s.length === 0
      ) {
        const coinTypeTag = `keyRing-${
          ChainIdHelper.parse(chainInfo.chainId).identifier
        }-coinType`;
        coinTypes[coinTypeTag] = chainInfo.bip44.coinType;
      }
    }

    operationGuard();
    const id = await this.addKeyRingVault(
      {
        ...vaultData.insensitive,
        ...coinTypes,
        keyRingName: name,
        keyRingType: keyRing.supportedKeyRingType(),
        keyRingMeta: meta ?? {},
      },
      vaultData.sensitive,
      operationGuard
    );

    return id;
  }

  async createLedgerKeyRing(
    pubKey: Uint8Array,
    app: string,
    bip44Path: BIP44HDPath,
    name: string,
    password?: string,
    meta?: PlainObject
  ): Promise<string> {
    if (!this.vaultService.isSignedUp) {
      if (!password) {
        throw new Error("Must provide password to sign in to vault");
      }

      await this.vaultService.signUp(password);
    }

    KeyRingService.validateBIP44Path(bip44Path);

    const keyRing = this.getKeyRing("ledger");
    const operationGuard = this.vaultService.captureOperationGuard();
    const vaultData = await keyRing.createKeyRingVault(pubKey, app, bip44Path);

    operationGuard();
    const id = await this.addKeyRingVault(
      {
        ...vaultData.insensitive,
        keyRingName: name,
        keyRingType: keyRing.supportedKeyRingType(),
        keyRingMeta: meta ?? {},
      },
      vaultData.sensitive,
      operationGuard
    );

    return id;
  }

  async createKeystoneKeyRing(
    multiAccounts: MultiAccounts,
    name: string,
    password?: string
  ): Promise<string> {
    if (!this.vaultService.isSignedUp) {
      if (!password) {
        throw new Error("Must provide password to sign in to vault");
      }

      await this.vaultService.signUp(password);
    }

    multiAccounts.keys.forEach((key) => {
      const result = KeyRingService.parseBIP44Path(key.path);
      KeyRingService.validateBIP44Path(result.path);
    });

    const keyRing = this.getKeyRing("keystone");
    const operationGuard = this.vaultService.captureOperationGuard();
    const vaultData = await keyRing.createKeyRingVault(multiAccounts);

    // Finalize coin type if only one coin type exists.
    const coinTypes: Record<string, number | undefined> = {};
    const chainInfos = this.chainsService.getChainInfos();
    for (const chainInfo of chainInfos) {
      if (
        !chainInfo.alternativeBIP44s ||
        chainInfo.alternativeBIP44s.length === 0
      ) {
        const coinTypeTag = `keyRing-${
          ChainIdHelper.parse(chainInfo.chainId).identifier
        }-coinType`;
        coinTypes[coinTypeTag] = chainInfo.bip44.coinType;
      }
    }

    operationGuard();
    const id = await this.addKeyRingVault(
      {
        ...vaultData.insensitive,
        ...coinTypes,
        keyRingName: name,
        keyRingType: keyRing.supportedKeyRingType(),
      },
      vaultData.sensitive,
      operationGuard
    );

    return id;
  }

  async createPrivateKeyKeyRing(
    privateKey: Uint8Array,
    meta: PlainObject,
    name: string,
    password?: string
  ): Promise<string> {
    if (!this.vaultService.isSignedUp) {
      if (!password) {
        throw new Error("Must provide password to sign in to vault");
      }

      await this.vaultService.signUp(password);
    }

    const keyRing = this.getKeyRing("private-key");
    const operationGuard = this.vaultService.captureOperationGuard();
    const vaultData = await keyRing.createKeyRingVault(privateKey);

    operationGuard();
    const id = await this.addKeyRingVault(
      {
        ...vaultData.insensitive,
        keyRingName: name,
        keyRingType: keyRing.supportedKeyRingType(),
        keyRingMeta: meta ?? {},
      },
      vaultData.sensitive,
      operationGuard
    );

    return id;
  }

  async initializeEthereumLedgerKey(
    env: Env,
    vaultId: string,
    expected: NetworkAuthoritySnapshot,
    ledger: LedgerService
  ): Promise<void> {
    if (this.keyRingStatus !== "unlocked")
      throw new Error("Wallet unavailable");

    const readGuard = this.capturePublicKeyRead(vaultId);
    const identityRevision = this.identityRevision;
    let networkRevoked = false;
    let configGeneration: number | undefined;
    const matchesSelection = (selection: NetworkAuthoritySnapshot) =>
      selection.chainId === expected.chainId &&
      selection.revision === expected.revision;
    const assertCurrent = () => {
      readGuard();
      if (
        this.identityRevision !== identityRevision ||
        this.vaultService.persistenceSections.selectedVaultId !== vaultId ||
        networkRevoked
      ) {
        throw new Error("Ethereum Ledger initialization revoked");
      }
      if (
        !KeyRingService.isEthereumLedgerNetwork(
          this.chainsService.resolveRegisteredChainFamily(expected.chainId)
        )
      ) {
        throw new Error(
          "Network does not support Ethereum Ledger initialization"
        );
      }
    };

    const unsubscribe = this.chainsService.subscribeRuntimeContext(
      (selection, generation) => {
        if (
          !matchesSelection(selection) ||
          (configGeneration !== undefined && configGeneration !== generation)
        ) {
          networkRevoked = true;
        }
      }
    );
    try {
      const current = await this.chainsService.getRuntimeContext();
      if (!matchesSelection(current.snapshot)) networkRevoked = true;
      configGeneration = current.configGeneration;
      assertCurrent();

      const vault = this.vaultService.getVault("keyRing", vaultId);
      if (!vault || vault.insensitive["keyRingType"] !== "ledger")
        throw new Error("Key is not from ledger");
      if (vault.insensitive["Ethereum"] !== undefined)
        throw new Error("App is already appended");
      const path = vault.insensitive["bip44Path"] as BIP44HDPath | undefined;
      if (!path) throw new Error("Missing Ledger derivation path");
      KeyRingService.validateBIP44Path(path);
      if (path.account >= 0x80000000 || path.addressIndex >= 0x80000000)
        throw new Error("Invalid Ledger derivation path");

      const pubKey = await ledger.getPublicKey(env, LedgerApp.Ethereum, path);
      assertCurrent();
      const key = new PubKeySecp256k1(pubKey);
      // Converting to the other encoding forces validation of the curve point.
      key.toBytes(pubKey.length === 33);

      // Take the existing queues only for persistence, in the same order as
      // wallet selection. Hardware interactions must allow switches and locks.
      await this.identityCommand(() =>
        this.chainsService.withNetworkSnapshot(expected, async () => {
          assertCurrent();
          await this.appendLedgerKeyRing(
            vaultId,
            key.toBytes(),
            "Ethereum",
            assertCurrent
          );
        })
      );
    } finally {
      unsubscribe();
    }
  }

  async appendLedgerKeyRing(
    id: string,
    pubKey: Uint8Array,
    app: string,
    guard?: () => void
  ) {
    const vault = this.vaultService.getVault("keyRing", id);
    if (!vault) {
      throw new Error("Vault is null");
    }

    if (vault.insensitive["keyRingType"] !== "ledger") {
      throw new Error("Key is not from ledger");
    }

    if (vault.insensitive[app]) {
      throw new Error("App is already appended");
    }

    const pubKeyHex = Buffer.from(pubKey).toString("hex");
    await this.vaultService.patchInsensitiveToVault(
      "keyRing",
      id,
      (latest) => {
        if (latest["keyRingType"] !== "ledger")
          throw new Error("Key is not from ledger");
        if (latest[app] !== undefined)
          throw new Error("App is already appended");
        return { ...latest, [app]: { pubKey: pubKeyHex } };
      },
      guard
    );
  }

  async appendLedgerExtendedKeyRings(
    vaultId: string,
    extendedKeys: ExtendedKey[],
    app: string
  ) {
    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    if (vault.insensitive["keyRingType"] !== "ledger") {
      throw new Error("Key is not from ledger");
    }

    const pathToDescriptor: Record<string, string> = {};

    for (const {
      xpub,
      derivationPath,
      masterFingerprint,
      type,
    } of extendedKeys) {
      // Parse and validate derivation path (`m/purpose'/coinType'/account'`)
      const segments = derivationPath.split("/").filter(Boolean);
      const purposeIndex = segments[0] === "m" ? 1 : 0;

      if (segments.length !== purposeIndex + 3) {
        throw new Error("Invalid derivation path");
      }

      const purpose = parseInt(
        segments[purposeIndex].endsWith("'")
          ? segments[purposeIndex].slice(0, -1)
          : segments[purposeIndex]
      );
      const coinType = parseInt(
        segments[purposeIndex + 1].endsWith("'")
          ? segments[purposeIndex + 1].slice(0, -1)
          : segments[purposeIndex + 1]
      );
      const account = parseInt(
        segments[purposeIndex + 2].endsWith("'")
          ? segments[purposeIndex + 2].slice(0, -1)
          : segments[purposeIndex + 2]
      );

      if (app === "Bitcoin" || app === "Bitcoin Test") {
        if (purpose === 44 || type === "pkh") {
          throw new Error("Legacy address is not supported for Bitcoin");
        }
      }

      if (
        (purpose === 86 && type !== "tr") ||
        (purpose === 84 && type !== "wpkh") ||
        (purpose === 44 && type !== "pkh")
      ) {
        throw new Error(
          `Address type is not matching with purpose ${purpose} and type ${type}`
        );
      }

      // Use account path as key for descriptor
      const accountPath = `m/${purpose}'/${coinType}'/${account}'`;
      const descriptor = Descriptor.create(
        type,
        masterFingerprint,
        accountPath,
        xpub
      );

      pathToDescriptor[accountPath] = descriptor;
    }

    await this.vaultService.patchInsensitiveToVault(
      "keyRing",
      vaultId,
      (latest) => {
        if (latest["keyRingType"] !== "ledger")
          throw new Error("Key is not from ledger");
        return {
          ...latest,
          [app]: { ...(latest[app] as PlainObject), ...pathToDescriptor },
        };
      }
    );
  }
  getPubKeySelected(chainId: string): Promise<PubKeySecp256k1> {
    return this.getPubKey(chainId, this.selectedVaultId);
  }

  getKeyRingNameSelected(): string {
    return this.getKeyRingName(this.selectedVaultId);
  }

  getKeyRingName(vaultId: string): string {
    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    return (vault.insensitive["keyRingName"] as string) || "Keplr Account";
  }

  @action
  async changeKeyRingName(vaultId: string, name: string, nameByChain?: string) {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    await this.vaultService.patchInsensitiveToVault(
      "keyRing",
      vaultId,
      (latest) => ({
        ...latest,
        keyRingName: name,
        keyRingMeta: {
          ...(latest["keyRingMeta"] as PlainObject),
          ...(nameByChain === undefined ? {} : { nameByChain }),
        },
      })
    );

    if (this.selectedVaultId === vault.id) {
      this.interactionService.dispatchEvent(
        WEBPAGE_PORT,
        "keystore-changed",
        {}
      );
    }
  }

  async changeKeyRingNameInteractive(
    env: Env,
    vaultId: string,
    defaultName: string,
    editable: boolean
  ): Promise<string> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    return await this.interactionService.waitApproveV2(
      env,
      `/wallet/change-name?id=${vaultId}`,
      "change-keyring-name",
      {
        defaultName,
        editable,
      },
      async (name: string) => {
        await this.changeKeyRingName(vaultId, name);
        return name;
      }
    );
  }

  async deleteKeyRing(vaultId: string, password: string) {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    const guard = this.vaultService.captureOperationGuard();
    await this.vaultService.checkUserPassword(password);

    const wasSelected = await this.identityCommand(async () => {
      guard();
      const wasSelected = this.selectedVaultId === vaultId;
      await this.publishIdentity("delete", () =>
        this.vaultService.removeVault(
          "keyRing",
          vaultId,
          (previous, remaining) =>
            this.transitionSelection(
              previous,
              previous.selectedVaultId === vaultId || !previous.selectedVaultId
                ? remaining[0] ?? null
                : previous.selectedVaultId
            )
        )
      );
      return wasSelected;
    });

    // The acknowledged final keyRing removal already commits the unsigned tombstone.

    return wasSelected;
  }

  signSelected(
    chainId: string,
    data: Uint8Array,
    digestMethod: "sha256" | "keccak256"
  ): Promise<{
    readonly r: Uint8Array;
    readonly s: Uint8Array;
    readonly v: number | null;
  }> {
    return this.sign(chainId, this.selectedVaultId, data, digestMethod);
  }

  getPubKey(chainId: string, vaultId: string): Promise<PubKeySecp256k1> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    const purpose =
      (() => {
        if ("cosmos" in modularChainInfo) {
          return modularChainInfo.cosmos.bip44.purpose;
        }

        if ("bitcoin" in modularChainInfo) {
          return modularChainInfo.bitcoin.bip44.purpose;
        }
      })() ?? DEFAULT_BIP44_PURPOSE;

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainId).identifier
    }-coinType`;

    const coinType = (() => {
      if (vault.insensitive[coinTypeTag]) {
        return vault.insensitive[coinTypeTag] as number;
      }

      if ("cosmos" in modularChainInfo) {
        return modularChainInfo.cosmos.bip44.coinType;
      }

      // TODO: starknet에서는 일단 코인타입을 9004로 고정해서 쓴다.
      //       일단은 임시조치인데 나중에 다른 방식으로 바뀔수도 있다.
      if ("starknet" in modularChainInfo) {
        return 9004;
      }

      if ("bitcoin" in modularChainInfo) {
        return modularChainInfo.bitcoin.bip44.coinType;
      }

      throw new Error("Can't determine default coin type");
    })();

    return this.getPubKeyWithVault(vault, purpose, coinType, modularChainInfo);
  }

  getPubKeyStarknet(chainId: string, vaultId: string): Promise<PubKeyStarknet> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    return this.getStarknetPubKeyWithVault(vault, modularChainInfo);
  }

  getPubKeyBitcoin(
    chainId: string,
    vaultId: string,
    network: BitcoinNetwork
  ): Promise<PubKeyBitcoinCompatible> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    const purpose =
      (() => {
        if ("bitcoin" in modularChainInfo) {
          return modularChainInfo.bitcoin.bip44.purpose;
        }
      })() ?? DEFAULT_BIP44_PURPOSE;

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainId).identifier
    }-coinType`;

    const coinType = (() => {
      if (vault.insensitive[coinTypeTag]) {
        return vault.insensitive[coinTypeTag] as number;
      }

      if ("bitcoin" in modularChainInfo) {
        return modularChainInfo.bitcoin.bip44.coinType;
      }

      throw new Error("Can't determine default coin type");
    })();

    return this.getPubKeyBitcoinWithVault(
      vault,
      purpose,
      coinType,
      network,
      modularChainInfo
    );
  }

  getPubKeyWithNotFinalizedCoinType(
    chainId: string,
    vaultId: string,
    purpose: number,
    coinType: number
  ): Promise<PubKeySecp256k1> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    if ("cosmos" in modularChainInfo) {
      if (
        modularChainInfo.cosmos.bip44.coinType !== coinType &&
        !(modularChainInfo.cosmos.alternativeBIP44s ?? []).find(
          (path) => path.coinType === coinType
        )
      ) {
        throw new Error("Coin type is not associated to chain");
      }
    } else if ("starknet" in modularChainInfo) {
      // TODO: starknet에서는 일단 코인타입을 9004로 고정해서 쓴다.
      //       일단은 임시조치인데 나중에 다른 방식으로 바뀔수도 있다.
      if (coinType !== 9004) {
        throw new Error("Coin type is not associated to chain");
      }
    } else if ("bitcoin" in modularChainInfo) {
      if (modularChainInfo.bitcoin.bip44.coinType !== coinType) {
        throw new Error("Coin type is not associated to chain");
      }
    } else {
      throw new Error("Can't know that the coin type is associated to chain");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    if (
      vault.insensitive["keyRingType"] !== "mnemonic" &&
      vault.insensitive["keyRingType"] !== "keystone"
    ) {
      throw new Error("Key is not needed to be finalized");
    }

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainId).identifier
    }-coinType`;

    if (vault.insensitive[coinTypeTag]) {
      throw new Error("Coin type is already finalized");
    }

    return this.getPubKeyWithVault(vault, purpose, coinType, modularChainInfo);
  }

  async sign(
    chainId: string,
    vaultId: string,
    data: Uint8Array,
    digestMethod: "sha256" | "keccak256" | "hash256" | "noop"
  ): Promise<{
    readonly r: Uint8Array;
    readonly s: Uint8Array;
    readonly v: number | null;
  }> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    const purpose =
      (() => {
        if ("cosmos" in modularChainInfo) {
          return modularChainInfo.cosmos.bip44.purpose;
        }

        if ("bitcoin" in modularChainInfo) {
          return modularChainInfo.bitcoin.bip44.purpose;
        }
      })() ?? DEFAULT_BIP44_PURPOSE;

    const coinType = (() => {
      if ("cosmos" in modularChainInfo) {
        const coinTypeTag = `keyRing-${
          ChainIdHelper.parse(chainId).identifier
        }-coinType`;

        if (vault.insensitive[coinTypeTag]) {
          return vault.insensitive[coinTypeTag] as number;
        }

        return modularChainInfo.cosmos.bip44.coinType;
      } else if ("starknet" in modularChainInfo) {
        // TODO: starknet에서는 일단 코인타입을 9004로 고정해서 쓴다.
        //       일단은 임시조치인데 나중에 다른 방식으로 바뀔수도 있다.
        return 9004;
      } else if ("bitcoin" in modularChainInfo) {
        return modularChainInfo.bitcoin.bip44.coinType;
      } else {
        throw new Error("Can't determine default coin type");
      }
    })();

    const operationGuard = this.vaultService.captureOperationGuard();
    const signature = await this.signWithVault(
      vault,
      purpose,
      coinType,
      data,
      digestMethod,
      modularChainInfo
    );

    if (this.needKeyCoinTypeFinalize(vault.id, chainId)) {
      await this.finalizeKeyCoinType(vault.id, chainId, coinType);
    }

    let enabledChanges = false;
    for (const modularChainInfo of this.chainsService.getModularChainInfoWithLinkedChainKey(
      chainId
    )) {
      const chainId = modularChainInfo.chainId;
      if (
        !this.needKeyCoinTypeFinalize(vault.id, chainId) &&
        !this.chainsUIService.isEnabled(vault.id, chainId)
      ) {
        await this.chainsUIService.enableChain(vault.id, chainId);
        enabledChanges = true;
      }
    }
    if (enabledChanges) {
      ChainsUIForegroundService.invokeEnabledChainIdentifiersUpdated(
        this.eventMsgRequester,
        vault.id
      );
    }

    operationGuard();
    return signature;
  }

  async signPsbt(
    chainId: string,
    vaultId: string,
    psbt: Psbt,
    inputsToSign: {
      index: number;
      address: string;
      hdPath?: string;
      tapLeafHashesToSign?: NodeBuffer[];
    }[],
    network: BitcoinNetwork,
    options?: SignPsbtOptions
  ) {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const modularChainInfo = this.requireNonCardanoChain(chainId);

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    const purpose =
      (() => {
        if ("bitcoin" in modularChainInfo) {
          return modularChainInfo.bitcoin.bip44.purpose;
        }
      })() ?? DEFAULT_BIP44_PURPOSE;

    const coinType = (() => {
      if ("bitcoin" in modularChainInfo) {
        return modularChainInfo.bitcoin.bip44.coinType;
      }

      throw new Error("Can't determine default coin type");
    })();

    const operationGuard = this.vaultService.captureOperationGuard();
    const signedPsbt = await this.signPsbtWithVault(
      vault,
      purpose,
      coinType,
      psbt,
      inputsToSign,
      network,
      modularChainInfo,
      options
    );

    if (this.needKeyCoinTypeFinalize(vault.id, chainId)) {
      await this.finalizeKeyCoinType(vault.id, chainId, coinType);
    }

    let enabledChanges = false;
    for (const modularChainInfo of this.chainsService.getModularChainInfoWithLinkedChainKey(
      chainId
    )) {
      const chainId = modularChainInfo.chainId;
      if (
        !this.needKeyCoinTypeFinalize(vault.id, chainId) &&
        !this.chainsUIService.isEnabled(vault.id, chainId)
      ) {
        await this.chainsUIService.enableChain(vault.id, chainId);
        enabledChanges = true;
      }
    }
    if (enabledChanges) {
      ChainsUIForegroundService.invokeEnabledChainIdentifiersUpdated(
        this.eventMsgRequester,
        vault.id
      );
    }

    operationGuard();
    return signedPsbt;
  }

  getStarknetPubKeyWithVault(
    vault: Vault,
    modularChainInfo: ModularChainInfo
  ): Promise<PubKeyStarknet> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    modularChainInfo = this.requireNonCardanoChain(modularChainInfo.chainId);
    const keyRing = this.getVaultKeyRing(vault);

    if (typeof keyRing.getPubKeyStarknet !== "function") {
      throw new Error("This keyring doesn't support 'getPubKeyStarknet'");
    }

    return Promise.resolve(keyRing.getPubKeyStarknet(vault, modularChainInfo));
  }

  getPubKeyWithVault(
    vault: Vault,
    purpose: number,
    coinType: number,
    modularChainInfo: ModularChainInfo
  ): Promise<PubKeySecp256k1> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    modularChainInfo = this.requireNonCardanoChain(modularChainInfo.chainId);
    const keyRing = this.getVaultKeyRing(vault);

    return Promise.resolve(
      keyRing.getPubKey(vault, purpose, coinType, modularChainInfo)
    );
  }

  getPubKeyBitcoinWithVault(
    vault: Vault,
    purpose: number,
    coinType: number,
    network: BitcoinNetwork,
    modularChainInfo: ModularChainInfo
  ): Promise<PubKeyBitcoinCompatible> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    modularChainInfo = this.requireNonCardanoChain(modularChainInfo.chainId);
    const keyRing = this.getVaultKeyRing(vault);

    if (typeof keyRing.getPubKeyBitcoin !== "function") {
      return Promise.resolve(
        (async () =>
          (
            await keyRing.getPubKey(vault, purpose, coinType, modularChainInfo)
          ).toBitcoinPubKey(network))()
      );
    }

    return Promise.resolve(
      keyRing.getPubKeyBitcoin(
        vault,
        purpose,
        coinType,
        network,
        modularChainInfo
      )
    );
  }
  signWithVault(
    vault: Vault,
    purpose: number,
    coinType: number,
    data: Uint8Array,
    digestMethod: "sha256" | "keccak256" | "hash256" | "noop",
    modularChainInfo: ModularChainInfo
  ): Promise<{
    readonly r: Uint8Array;
    readonly s: Uint8Array;
    readonly v: number | null;
  }> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    modularChainInfo = this.requireNonCardanoChain(modularChainInfo.chainId);
    const keyRing = this.getVaultKeyRing(vault);

    return Promise.resolve(
      keyRing.sign(
        vault,
        purpose,
        coinType,
        data,
        digestMethod,
        modularChainInfo
      )
    );
  }

  signPsbtWithVault(
    vault: Vault,
    purpose: number,
    coinType: number,
    psbt: Psbt,
    inputsToSign: {
      index: number;
      address: string;
      hdPath?: string;
      tapLeafHashesToSign?: NodeBuffer[];
    }[],
    network: BitcoinNetwork,
    modularChainInfo: ModularChainInfo,
    options?: SignPsbtOptions
  ) {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    modularChainInfo = this.requireNonCardanoChain(modularChainInfo.chainId);
    const keyRing = this.getVaultKeyRing(vault);

    if (typeof keyRing.signPsbt !== "function") {
      throw new Error("This keyring doesn't support 'signPsbt'");
    }

    return Promise.resolve(
      keyRing.signPsbt(
        vault,
        purpose,
        coinType,
        psbt,
        inputsToSign,
        network,
        modularChainInfo,
        options
      )
    );
  }

  async showSensitiveKeyRingData(
    vaultId: string,
    password: string
  ): Promise<string> {
    if (this.vaultService.isLocked) {
      throw new Error("KeyRing is locked");
    }

    const vault = this.vaultService.getVault("keyRing", vaultId);
    if (!vault) {
      throw new Error("Vault is null");
    }

    await this.vaultService.checkUserPassword(password);

    switch (vault.insensitive["keyRingType"]) {
      case "mnemonic": {
        const sensitive = this.vaultService.decrypt(vault.sensitive);
        return sensitive["mnemonic"] as string;
      }
      case "private-key": {
        const sensitive = this.vaultService.decrypt(vault.sensitive);
        return sensitive["privateKey"] as string;
      }
      default: {
        throw new Error("Unsupported keyRing type to show sensitive data");
      }
    }
  }

  async checkUserPassword(password: string): Promise<boolean> {
    try {
      await this.vaultService.checkUserPassword(password);
    } catch (e) {
      return false;
    }

    return true;
  }

  async changeUserPassword(
    prevUserPassword: string,
    newUserPassword: string
  ): Promise<void> {
    await this.vaultService.changeUserPassword(
      prevUserPassword,
      newUserPassword
    );
  }

  async exportKeyRingVaults(password: string): Promise<ExportedKeyRingVault[]> {
    await this.vaultService.checkUserPassword(password);

    const result: ExportedKeyRingVault[] = [];
    for (const vault of this.getKeyRingVaults()) {
      if (vault.insensitive["keyRingType"] === "mnemonic") {
        const decrypted = this.vaultService.decrypt(vault.sensitive);
        result.push({
          type: "mnemonic",
          id: vault.id,
          insensitive: vault.insensitive,
          sensitive: decrypted["mnemonic"] as string,
        });
      }
      if (vault.insensitive["keyRingType"] === "private-key") {
        const decrypted = this.vaultService.decrypt(vault.sensitive);
        result.push({
          type: "private-key",
          id: vault.id,
          insensitive: vault.insensitive,
          sensitive: decrypted["privateKey"] as string,
        });
      }
    }

    return result;
  }

  // Legacy
  async exportKeyRingData(
    password: string
  ): Promise<Legacy.ExportKeyRingData[]> {
    await this.vaultService.checkUserPassword(password);

    const result: Legacy.ExportKeyRingData[] = [];

    for (const keyInfo of this.getKeyInfos()) {
      const meta: { [key: string]: string } = {
        __id__: keyInfo.id,
        name: keyInfo.name,
      };

      switch (keyInfo.type) {
        case "mnemonic": {
          const mnemonic = await this.showSensitiveKeyRingData(
            keyInfo.id,
            password
          );

          result.push({
            bip44HDPath: (keyInfo.insensitive["bip44Path"] as any) ?? {
              account: 0,
              change: 0,
              addressIndex: 0,
            },
            coinTypeForChain: (() => {
              const res: {
                [identifier: string]: number;
              } = {};

              for (const chainInfo of this.chainsService.getChainInfos()) {
                const identifier = ChainIdHelper.parse(
                  chainInfo.chainId
                ).identifier;
                const coinTypeTag = `keyRing-${identifier}-coinType`;
                if (keyInfo.insensitive[coinTypeTag] != null) {
                  res[identifier] = keyInfo.insensitive[coinTypeTag] as number;
                }
              }

              return res;
            })(),
            key: mnemonic,
            meta,
            type: "mnemonic",
          });

          break;
        }
        case "private-key": {
          if (
            typeof keyInfo.insensitive === "object" &&
            keyInfo.insensitive["keyRingMeta"] &&
            typeof keyInfo.insensitive["keyRingMeta"] === "object" &&
            keyInfo.insensitive["keyRingMeta"]["web3Auth"] &&
            typeof keyInfo.insensitive["keyRingMeta"]["web3Auth"] === "object"
          ) {
            const web3Auth = keyInfo.insensitive["keyRingMeta"]["web3Auth"];
            if (
              (web3Auth["type"] === "google" || web3Auth["type"] === "apple") &&
              web3Auth["email"]
            ) {
              meta["socialType"] = web3Auth["type"];
              meta["email"] = web3Auth["email"] as string;
            } else {
              // Keplr mobile only supports google web3Auth.
              continue;
            }
          }

          const privateKey = (
            await this.showSensitiveKeyRingData(keyInfo.id, password)
          ).replace("0x", "");

          result.push({
            // bip44HDPath is not used
            bip44HDPath: {
              account: 0,
              change: 0,
              addressIndex: 0,
            },
            // coinTypeForChain is not used
            coinTypeForChain: {},
            key: privateKey,
            meta,
            type: "privateKey",
          });

          break;
        }
      }
    }

    return result;
  }

  protected getVaultKeyRing(vault: Vault): KeyRing {
    for (const keyRing of this.keyRings) {
      if (vault.insensitive["keyRingType"] === keyRing.supportedKeyRingType()) {
        return keyRing;
      }
    }

    throw new Error("Unsupported keyRing vault");
  }

  protected getKeyRing(type: string): KeyRing {
    for (const keyRing of this.keyRings) {
      if (type === keyRing.supportedKeyRingType()) {
        return keyRing;
      }
    }

    throw new Error(`Unsupported keyRing ${type}`);
  }

  searchKeyRings(
    searchText: string,
    ignoreChainEnabled: boolean = false
  ): KeyInfo[] {
    searchText = searchText.trim();

    const keyInfos = this.getKeyInfos();

    if (!searchText) {
      return keyInfos;
    }

    const nameSearchKeyInfos = keyInfos.filter((keyInfo) => {
      return keyInfo.name.toLowerCase().includes(searchText.toLowerCase());
    });

    let bech32AddressSearchKeyInfos: KeyInfo[] = [];
    let hexAddressSearchKeyInfos: KeyInfo[] = [];
    if (searchText.length >= 8) {
      const isHex = (() => {
        if (searchText.startsWith("0x")) {
          return true;
        }
        try {
          const s = Buffer.from(searchText, "hex");
          return s.toString().toLowerCase() === searchText.toLowerCase();
        } catch {
          return false;
        }
      })();

      if (isHex) {
        hexAddressSearchKeyInfos = keyInfos.filter((keyInfo) => {
          const modularChainInfos =
            this.chainsUIService.enabledModularChainInfosForVault(keyInfo.id);
          // TODO: 다른 체인도 지원하기
          const chainInfos = modularChainInfos
            .filter((c) => "cosmos" in c)
            .map((c) => {
              if (!("cosmos" in c)) {
                throw new Error("Unsupported chain");
              }
              return c.cosmos;
            });

          let evmEnabled = false;
          for (const chainInfo of chainInfos) {
            if (KeyRingService.isEthermintLike(chainInfo)) {
              evmEnabled = true;
            }
          }
          if (!evmEnabled && !ignoreChainEnabled) {
            return false;
          }

          for (const [key, value] of Object.entries(keyInfo.insensitive)) {
            for (const chainInfo of chainInfos) {
              try {
                const hexAddress =
                  KeyRingService.getAddressHexStringFromKeyInfo(
                    chainInfo,
                    keyInfo,
                    key,
                    value,
                    true
                  );

                if (
                  hexAddress.includes(
                    searchText.replace("0x", "").toLowerCase()
                  )
                ) {
                  return true;
                }
              } catch {
                // noop
              }
            }
          }
        });
      }
    }

    if (searchText.length >= 3) {
      const isHex = (() => {
        if (searchText.startsWith("0x")) {
          return true;
        }
        try {
          const s = Buffer.from(searchText, "hex");
          return s.toString().toLowerCase() === searchText.toLowerCase();
        } catch {
          return false;
        }
      })();

      if (!isHex) {
        let targetChainInfos: ChainInfo[] = (() => {
          const i = searchText.indexOf("1");
          if (i < 0) {
            return [];
          }
          const prefix = searchText.slice(0, i);
          const result: ChainInfo[] = [];
          for (const chainInfo of this.chainsService.getChainInfos()) {
            if (chainInfo.bech32Config?.bech32PrefixAccAddr === prefix) {
              result.push(chainInfo);
            }
          }
          return result;
        })();

        bech32AddressSearchKeyInfos = keyInfos.filter((keyInfo) => {
          if (!ignoreChainEnabled) {
            targetChainInfos = targetChainInfos.filter((chainInfo) => {
              return this.chainsUIService.isEnabled(
                keyInfo.id,
                chainInfo.chainId
              );
            });
          }

          const chainInfos = (() => {
            if (ignoreChainEnabled) {
              return this.chainsService.getChainInfos();
            }
            return targetChainInfos.length > 0
              ? targetChainInfos
              : (() => {
                  const modularChainInfos =
                    this.chainsUIService.enabledModularChainInfosForVault(
                      keyInfo.id
                    );
                  // TODO: 다른 체인도 지원하기
                  return modularChainInfos
                    .filter((c) => "cosmos" in c)
                    .map((c) => {
                      if (!("cosmos" in c)) {
                        throw new Error("Unsupported chain");
                      }
                      return c.cosmos;
                    });
                })();
          })();

          for (const chainInfo of chainInfos) {
            for (const [key, value] of Object.entries(keyInfo.insensitive)) {
              try {
                const isEVM = KeyRingService.isEthermintLike(chainInfo);

                const hexAddress =
                  KeyRingService.getAddressHexStringFromKeyInfo(
                    chainInfo,
                    keyInfo,
                    key,
                    value,
                    isEVM
                  );

                if (chainInfo.bech32Config == null) {
                  return false;
                }

                const bech32Address = this.getKeySearchBech32FromHex(
                  chainInfo.bech32Config.bech32PrefixAccAddr,
                  hexAddress
                );
                if (bech32Address.includes(searchText.toLowerCase())) {
                  return true;
                }
              } catch {
                // noop
              }
            }
          }
        });
      }
    }

    const exists = new Map<string, boolean>();
    for (const keyInfo of nameSearchKeyInfos) {
      exists.set(keyInfo.id, true);
    }
    for (const keyInfo of bech32AddressSearchKeyInfos) {
      exists.set(keyInfo.id, true);
    }
    for (const keyInfo of hexAddressSearchKeyInfos) {
      exists.set(keyInfo.id, true);
    }

    return keyInfos.filter((keyInfo) => exists.get(keyInfo.id));
  }

  protected getKeySearchBech32FromHex(prefix: string, hex: string): string {
    const key = `${prefix}/${hex}`;
    const cache = this.cacheKeySearchHexToBech32.get(key);
    if (cache) {
      return cache;
    }
    const value = new Bech32Address(Buffer.from(hex, "hex")).toBech32(prefix);
    this.cacheKeySearchHexToBech32.set(key, value);
    return value;
  }

  protected static getAddressHexStringFromKeyInfo(
    chainInfo: ChainInfo,
    keyInfo: KeyInfo,
    key: string,
    value: PlainObject | Primitive | undefined,
    isEVM: boolean
  ): string {
    let publicKeyText: string = "";
    if (keyInfo.type === "ledger") {
      if (
        value &&
        typeof value === "object" &&
        value["pubKey"] &&
        typeof value["pubKey"] === "string"
      ) {
        publicKeyText = value["pubKey"];
      }
    } else if (
      typeof value === "string" &&
      keyInfo.type === "private-key" &&
      key === "publicKey"
    ) {
      publicKeyText = value;
    } else if (
      typeof value === "string" &&
      keyInfo.type === "mnemonic" &&
      key.startsWith("pubKey-m/")
    ) {
      // if mnemonic
      const purpose = DEFAULT_BIP44_PURPOSE; // modularChainInfo(bitcoin 등)가 아닌 경우, 기본적으로 44' 경로를 사용
      const coinType = (() => {
        const coinTypeTag = `keyRing-${
          ChainIdHelper.parse(chainInfo.chainId).identifier
        }-coinType`;

        if (keyInfo.insensitive[coinTypeTag]) {
          return keyInfo.insensitive[coinTypeTag] as number;
        }

        return chainInfo.bip44.coinType;
      })();

      const bip44Path = keyInfo.insensitive["bip44Path"] as
        | BIP44HDPath
        | undefined;
      if (
        bip44Path &&
        key ===
          `pubKey-m/${purpose}'/${coinType}'/${bip44Path.account}'/${bip44Path.change}/${bip44Path.addressIndex}`
      ) {
        publicKeyText = value;
      }
    }
    if (!publicKeyText) {
      throw new Error("no public key text");
    }
    const publicKey = new PubKeySecp256k1(
      Buffer.from(publicKeyText.replace("0x", ""), "hex")
    );
    const address = isEVM
      ? publicKey.getEthAddress()
      : publicKey.getCosmosAddress();
    return Buffer.from(address).toString("hex").toLowerCase();
  }

  static parseBIP44Path(bip44Path: string): {
    purpose: number;
    coinType: number;
    path: BIP44HDPath;
  } {
    const metches = RegExp(/^m\/(\d+)'\/(\d+)'\/(\d+)'\/(\d+)\/(\d+)$/i).exec(
      bip44Path
    );
    if (!metches) {
      throw new Error("Invalid BIP44 hd path");
    }
    return {
      purpose: +metches[1],
      coinType: +metches[2],
      path: {
        account: +metches[3],
        change: +metches[4],
        addressIndex: +metches[5],
      },
    };
  }

  protected static validateBIP44Path(bip44Path: BIP44HDPath): void {
    if (!Number.isInteger(bip44Path.account) || bip44Path.account < 0) {
      throw new Error("Invalid account in hd path");
    }

    if (
      !Number.isInteger(bip44Path.change) ||
      !(bip44Path.change === 0 || bip44Path.change === 1)
    ) {
      throw new Error("Invalid change in hd path");
    }

    if (
      !Number.isInteger(bip44Path.addressIndex) ||
      bip44Path.addressIndex < 0
    ) {
      throw new Error("Invalid address index in hd path");
    }
  }

  async switchAccountByAddress(
    env: Env,
    address: string,
    origin: string
  ): Promise<void> {
    const resolver = this.accountSwitchResolver;
    if (!resolver) throw new Error("Account resolver unavailable");
    const revision = this.identityRevision;
    const session = this.vaultService.vaultSessionEpoch;
    const owner = this.vaultService.persistenceSections.selectedVaultId;
    if (!owner || this.keyRingStatus !== "unlocked")
      throw new Error("Wallet unavailable");
    const ownerGuard = this.capturePublicKeyRead(owner);
    const projection = await this.chainsService.getNetworkProjection();
    const { chainId, revision: networkRevision } = projection.selection;
    const registered = this.chainsService.resolveRegisteredChainFamily(chainId);
    if (
      !registered ||
      !["cosmos", "evm", "cardano"].includes(registered.family)
    )
      throw new Error("Account switching unavailable for network");
    const registryIdentity = JSON.stringify(registered);
    const assertCurrent = (ownRevision = revision) => {
      ownerGuard();
      if (
        this.identityRevision !== ownRevision ||
        this.vaultService.vaultSessionEpoch !== session ||
        this.vaultService.persistenceSections.selectedVaultId !== owner ||
        JSON.stringify(
          this.chainsService.resolveRegisteredChainFamily(chainId)
        ) !== registryIdentity
      )
        throw new Error("Account switch request revoked");
      this.permissionService.checkBasicAccessPermission(env, [chainId], origin);
    };
    // Permission may itself open a separate interaction; bind the owner before it.
    await this.permissionService.checkOrGrantBasicAccessPermission(
      env,
      [chainId],
      origin
    );
    assertCurrent();
    const assertNetwork = async () => {
      const current = await this.chainsService.getNetworkProjection();
      assertCurrent();
      if (
        current.selection.chainId !== chainId ||
        current.selection.revision !== networkRevision
      )
        throw new Error("Account switch network changed");
    };
    const resolveTarget = async (): Promise<string> => {
      const ids = this.getKeyRingVaults().map((vault) => vault.id);
      const rows = await resolver(chainId, ids);
      assertCurrent();
      const matches = rows.filter((row) => {
        if (
          row.status !== "fulfilled" ||
          !row.value ||
          !ids.includes(row.vaultId) ||
          row.value.vaultId !== row.vaultId
        )
          return false;
        const candidate =
          registered.family === "evm"
            ? row.value.ethereumHexAddress
            : row.value.bech32Address;
        return (
          typeof candidate === "string" &&
          candidate.length > 0 &&
          (registered.family === "evm"
            ? candidate.toLowerCase() === address.toLowerCase()
            : candidate === address)
        );
      });
      if (matches.length !== 1)
        throw new Error("Requested account unavailable or ambiguous");
      return matches[0].vaultId;
    };
    const targetVaultId = await resolveTarget();
    const targetGuard = this.capturePublicKeyRead(targetVaultId);
    const targetIdentity = this.publicAddressIdentity(targetVaultId, chainId);
    const assertTarget = () => {
      targetGuard();
      if (
        JSON.stringify(this.publicAddressIdentity(targetVaultId, chainId)) !==
        JSON.stringify(targetIdentity)
      )
        throw new Error("Account switch target changed");
    };
    await assertNetwork();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const operationId = Buffer.from(bytes).toString("hex");
    const request: AccountSwitchRequest = Object.freeze({
      operationId,
      origin,
      address,
      chainId,
      networkRevision,
      targetVaultId,
      targetAccount: targetIdentity.account,
    });
    const controller = new AbortController();
    let complete!: () => void;
    let fail!: (error: Error) => void;
    const completion = new Promise<void>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    const pending: PendingAccountSwitch = {
      request,
      env,
      state: "waiting",
      assertCurrent,
      assertTarget,
      resolveTarget,
      cancel: () => controller.abort(),
      complete,
      fail,
    };
    this.pendingAccountSwitches.set(operationId, pending);
    const unsubscribe = this.chainsService.subscribeRuntimeContext(
      (selection) => {
        if (pending.state !== "waiting") return;
        try {
          assertCurrent();
          assertTarget();
          if (
            selection.chainId !== chainId ||
            selection.revision !== networkRevision
          )
            throw new Error("Network changed");
        } catch {
          controller.abort();
        }
      }
    );
    // Generic interaction resolution is display lifecycle only. Once the exact
    // domain decision starts, only the authoritative commit settles the caller.
    void this.interactionService
      .waitApprove(
        env,
        "/switch-account-by-address",
        SwitchAccountMsg.type(),
        request,
        { signal: controller.signal }
      )
      .then(
        () => {
          if (pending.state === "waiting")
            fail(new Error("Account switch lacks authoritative completion"));
        },
        () => {
          if (pending.state === "waiting")
            fail(new Error("Account switch rejected or revoked"));
        }
      );
    try {
      await completion;
    } finally {
      unsubscribe();
      this.pendingAccountSwitches.delete(operationId);
      controller.abort();
    }
  }

  async getAccountSwitchState(
    interactionId: string,
    operationId: string
  ): Promise<{ active: boolean }> {
    const pending = this.pendingAccountSwitches.get(operationId);
    if (!pending || pending.state !== "waiting") return { active: false };
    try {
      pending.assertCurrent();
      pending.assertTarget();
      const current = await this.chainsService.getNetworkProjection();
      pending.assertCurrent();
      const interaction = this.interactionService
        .getInteractionWaitingDataArray()
        .find((item) => item.id === interactionId);
      return {
        active:
          !!interaction &&
          interaction.type === SwitchAccountMsg.type() &&
          JSON.stringify(interaction.data) ===
            JSON.stringify(pending.request) &&
          current.selection.chainId === pending.request.chainId &&
          current.selection.revision === pending.request.networkRevision,
      };
    } catch {
      return { active: false };
    }
  }

  async decideAccountSwitch(
    interactionId: string,
    operationId: string,
    approve: boolean
  ): Promise<AccountSwitchCompletion> {
    const pending = this.pendingAccountSwitches.get(operationId);
    const interaction = this.interactionService
      .getInteractionWaitingDataArray()
      .find((item) => item.id === interactionId);
    const live = () => {
      const current = this.interactionService
        .getInteractionWaitingDataArray()
        .find((item) => item.id === interactionId);
      if (
        !current ||
        current.type !== SwitchAccountMsg.type() ||
        JSON.stringify(current.data) !== JSON.stringify(pending?.request) ||
        this.pendingAccountSwitches.get(operationId) !== pending
      )
        throw new Error("Account switch interaction revoked");
    };
    if (!pending || !interaction || pending.state !== "waiting")
      throw new Error("Unknown account switch decision");
    live();
    const receipt = (
      outcome: AccountSwitchCompletion["outcome"]
    ): AccountSwitchCompletion => ({
      operationId,
      interactionId,
      outcome,
      targetVaultId: pending.request.targetVaultId,
      chainId: pending.request.chainId,
      networkRevision: pending.request.networkRevision,
    });
    if (!approve) {
      pending.fail(new Error("Account switch rejected"));
      this.interactionService.reject(interactionId);
      return receipt("rejected");
    }
    pending.state = "committing";
    try {
      await this.identityCommand(async () => {
        pending.assertCurrent();
        live();
        if ((await pending.resolveTarget()) !== pending.request.targetVaultId)
          throw new Error("Account switch target changed");
        pending.assertCurrent();
        pending.assertTarget();
        live();
        await this.chainsService.withNetworkSnapshot(
          {
            chainId: pending.request.chainId,
            revision: pending.request.networkRevision,
          },
          async () => {
            pending.assertCurrent();
            pending.assertTarget();
            live();
            const ownRevision = this.identityRevision + 1;
            await this.publishIdentity("select", () =>
              this.vaultService.updatePersistenceSections((previous) => {
                pending.assertCurrent(ownRevision);
                pending.assertTarget();
                live();
                return this.transitionSelection(
                  previous,
                  pending.request.targetVaultId
                );
              })
            );
          }
        );
      });
      pending.state = "committed";
      pending.complete();
      this.interactionService.approve(interactionId, undefined);
      return receipt("committed");
    } catch (error) {
      if (
        error instanceof VaultOperationRevokedAfterCommitError ||
        error instanceof VaultRemovalCallbacksAfterCommitError ||
        error instanceof KeyRingIdentityPublicationAfterCommitError
      ) {
        pending.state = "committed";
        pending.complete();
        this.interactionService.approve(interactionId, undefined);
        return receipt("committed-needs-refresh");
      }
      pending.fail(
        new Error(
          error instanceof RecoveryRequiredError
            ? "Account switch outcome requires reconciliation"
            : "Account switch failed or revoked"
        )
      );
      this.interactionService.reject(interactionId);
      if (error instanceof RecoveryRequiredError)
        throw new Error("Account switch outcome requires reconciliation");
      throw new Error("Account switch failed or revoked");
    }
  }

  static isEthermintLike(chainInfo: ChainInfo): boolean {
    return (
      chainInfo.bip44.coinType === 60 ||
      !!chainInfo.features?.includes("eth-address-gen") ||
      !!chainInfo.features?.includes("eth-key-sign")
    );
  }

  static isEthereumLedgerNetwork(
    network: RegisteredChainFamily | undefined
  ): boolean {
    return (
      !!network &&
      (network.family === "evm" || network.family === "cosmos") &&
      !network.chainInfo.cosmos.hideInUI &&
      (network.family === "evm" ||
        KeyRingService.isEthermintLike(network.chainInfo.cosmos))
    );
  }
}
