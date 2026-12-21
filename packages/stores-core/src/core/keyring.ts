import {
  BACKGROUND_PORT,
  MessageRequester,
  Message,
  KeplrError,
} from "@keplr-wallet/router";
import {
  autorun,
  computed,
  flow,
  flowResult,
  makeObservable,
  observable,
  runInAction,
} from "mobx";
import { toGenerator } from "@keplr-wallet/common";
import {
  AppendLedgerExtendedKeysMsg,
  AppendLedgerKeyAppMsg,
  InitializeEthereumLedgerKeyMsg,
  NetworkAuthoritySnapshot,
  BIP44HDPath,
  ChangeKeyRingNameMsg,
  ChangeUserPasswordMsg,
  CheckLegacyKeyRingPasswordMsg,
  CheckPasswordMsg,
  ComputeNotFinalizedKeyAddressesMsg,
  DeleteKeyRingMsg,
  ExportKeyRingDataMsg,
  ExtendedKey,
  FinalizeKeyCoinTypeMsg,
  GetKeyRingStatusMsg,
  GetKeyRingStatusOnlyMsg,
  KeyInfo,
  KeyRingStatus,
  KEYRING_COMMITTED_ERROR_MODULE,
  LockKeyRingMsg,
  NewKeystoneKeyMsg,
  NewLedgerKeyMsg,
  NewMnemonicKeyMsg,
  NewPrivateKeyKeyMsg,
  PlainObject,
  SearchKeyRingsMsg,
  SelectKeyRingMsg,
  ShowSensitiveKeyRingDataMsg,
  UnlockKeyRingMsg,
} from "@keplr-wallet/background";
import type {
  ExportKeyRingData,
  MultiAccounts,
} from "@keplr-wallet/background";
import { ChainInfo } from "@keplr-wallet/types";
import { ChainIdHelper } from "@keplr-wallet/cosmos";

export class KeyRingCommandAfterCommitError extends Error {
  readonly committed = true;
  constructor(readonly generation: number) {
    super("Wallet state committed; refresh before another operation");
  }
}

export class KeyRingStore {
  private publicationEpoch = 0;
  private statusRequest = 0;
  @observable
  protected _isInitialized: boolean = false;

  @observable
  protected _status: KeyRingStatus | "not-loaded" = "not-loaded";

  @observable
  protected _needMigration: boolean = false;

  @observable
  protected _isMigrating: boolean = false;

  @observable.ref
  protected _keyInfos: KeyInfo[] = [];

  constructor(
    protected readonly eventDispatcher: {
      dispatchEvent: (type: string) => void;
    },
    protected readonly requester: MessageRequester
  ) {
    makeObservable(this);

    this.init().catch((e) => {
      console.error("[KeyRingStore] init failed", e);
    });
  }

  async init(): Promise<void> {
    try {
      await this.refreshKeyRingStatus();
    } catch (e) {
      console.error("[KeyRingStore] refreshKeyRingStatus failed, retrying", e);
      // One retry after a short delay — first attempt can race background boot.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await this.refreshKeyRingStatus();
    }

    runInAction(() => {
      this._isInitialized = true;
    });
  }

  get needMigration(): boolean {
    return this._needMigration;
  }

  get isMigrating(): boolean {
    return this._isMigrating;
  }

  get isInitialized(): boolean {
    return this._isInitialized;
  }

  async waitUntilInitialized(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    return new Promise((resolve) => {
      const disposal = autorun(() => {
        if (this.isInitialized) {
          resolve();

          if (disposal) {
            disposal();
          }
        }
      });
    });
  }

  get status(): KeyRingStatus | "not-loaded" {
    return this._status;
  }

  get keyInfos(): KeyInfo[] {
    return this._keyInfos;
  }

  async fetchKeyRingStatus(): Promise<KeyRingStatus> {
    const msg = new GetKeyRingStatusOnlyMsg();
    const result = await this.requester.sendMessage(BACKGROUND_PORT, msg);
    return result.status;
  }

  @computed
  get selectedKeyInfo(): KeyInfo | undefined {
    return this._keyInfos.find((keyInfo) => keyInfo.isSelected);
  }

  get isEmpty(): boolean {
    return this._status === "empty";
  }

  @flow
  *refreshKeyRingStatus() {
    const epoch = this.publicationEpoch;
    const request = ++this.statusRequest;
    const msg = new GetKeyRingStatusMsg();
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    if (epoch !== this.publicationEpoch || request !== this.statusRequest)
      return;
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;
    this._needMigration = result.needMigration;
    this._isMigrating = result.isMigrating;
  }

  private async sendIdentityMessage<M extends Message<unknown>>(
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    try {
      return await this.requester.sendMessage(BACKGROUND_PORT, msg);
    } catch (error) {
      if (
        error instanceof KeplrError &&
        error.module === KEYRING_COMMITTED_ERROR_MODULE &&
        Number.isSafeInteger(error.code) &&
        error.code >= 0
      ) {
        try {
          const result = await this.requester.sendMessage(
            BACKGROUND_PORT,
            new GetKeyRingStatusMsg()
          );
          runInAction(() => {
            ++this.publicationEpoch;
            this._status = result.status;
            this._keyInfos = result.keyInfos;
            this._needMigration = result.needMigration;
            this._isMigrating = result.isMigrating;
          });
          this.eventDispatcher.dispatchEvent("keplr_keystorechange");
        } catch (refreshError) {
          console.warn("Committed wallet refresh failed", refreshError);
        }
        throw new KeyRingCommandAfterCommitError(error.code);
      }
      throw error;
    }
  }

  @flow
  *selectKeyRing(vaultId: string) {
    const msg = new SelectKeyRingMsg(vaultId);
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  needKeyCoinTypeFinalize(vaultId: string, chainInfo: ChainInfo): boolean {
    const keyInfo = this.keyInfos.find((keyInfo) => keyInfo.id === vaultId);
    if (!keyInfo) {
      return false;
    }

    if (keyInfo.type !== "mnemonic" && keyInfo.type !== "keystone") {
      return false;
    }

    const coinTypeTag = `keyRing-${
      ChainIdHelper.parse(chainInfo.chainId).identifier
    }-coinType`;

    return keyInfo.insensitive[coinTypeTag] == null;
  }

  async computeNotFinalizedKeyAddresses(
    vaultId: string,
    chainId: string
  ): Promise<
    {
      coinType: number;
      bech32Address: string;
    }[]
  > {
    const msg = new ComputeNotFinalizedKeyAddressesMsg(vaultId, chainId);

    return await this.sendIdentityMessage(msg);
  }

  async showKeyRing(vaultId: string, password: string) {
    const msg = new ShowSensitiveKeyRingDataMsg(vaultId, password);
    return await this.sendIdentityMessage(msg);
  }

  @flow
  *finalizeKeyCoinType(vaultId: string, chainId: string, coinType: number) {
    const msg = new FinalizeKeyCoinTypeMsg(vaultId, chainId, coinType);
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *newMnemonicKey(
    mnemonic: string,
    bip44HDPath: BIP44HDPath,
    name: string,
    password: string | undefined,
    meta?: PlainObject
  ) {
    const msg = new NewMnemonicKeyMsg(
      mnemonic,
      bip44HDPath,
      name,
      password,
      meta
    );
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;
    this.eventDispatcher.dispatchEvent("keplr_keystorechange");

    return result.vaultId;
  }

  @flow
  *newLedgerKey(
    pubKey: Uint8Array,
    app: string,
    bip44HDPath: BIP44HDPath,
    name: string,
    password: string | undefined,
    meta?: PlainObject
  ) {
    const msg = new NewLedgerKeyMsg(
      pubKey,
      app,
      bip44HDPath,
      name,
      password,
      meta
    );
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");

    return result.vaultId;
  }

  @flow
  *initializeEthereumLedgerKey(
    vaultId: string,
    selection: NetworkAuthoritySnapshot
  ) {
    yield* toGenerator(
      this.sendIdentityMessage(
        new InitializeEthereumLedgerKeyMsg(vaultId, selection)
      )
    );
    yield* toGenerator(flowResult(this.refreshKeyRingStatus()));
    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *appendLedgerKeyApp(vaultId: string, pubKey: Uint8Array, app: string) {
    const msg = new AppendLedgerKeyAppMsg(vaultId, pubKey, app);
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *appendLedgerExtendedKeys(vaultId: string, keys: ExtendedKey[], app: string) {
    const msg = new AppendLedgerExtendedKeysMsg(vaultId, keys, app);

    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *newKeystoneKey(
    multiAccounts: MultiAccounts,
    name: string,
    password: string | undefined
  ) {
    const msg = new NewKeystoneKeyMsg(multiAccounts, name, password);
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");

    return result.vaultId;
  }

  @flow
  *newPrivateKeyKey(
    privateKey: Uint8Array,
    meta: PlainObject,
    name: string,
    password: string | undefined
  ) {
    const msg = new NewPrivateKeyKeyMsg(privateKey, meta, name, password);
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");

    return result.vaultId;
  }

  @flow
  *lock() {
    const msg = new LockKeyRingMsg();
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    ++this.publicationEpoch;
    this._status = result.status;
    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *unlock(password: string) {
    if (this._needMigration) {
      this._isMigrating = true;
    }

    try {
      const msg = new UnlockKeyRingMsg(password);
      const result = yield* toGenerator(this.sendIdentityMessage(msg));
      ++this.publicationEpoch;
      this._status = result.status;
      this._keyInfos = result.keyInfos;

      this._needMigration = false;
      this.eventDispatcher.dispatchEvent("keplr_keystorechange");
    } finally {
      // Set the flag to false even if the migration is failed.
      this._isMigrating = false;
    }
  }

  @flow
  *unlockWithoutSyncStatus(password: string) {
    if (this._needMigration) {
      this._isMigrating = true;
    }

    try {
      const msg = new UnlockKeyRingMsg(password);
      const result = yield* toGenerator(this.sendIdentityMessage(msg));
      this._keyInfos = result.keyInfos;

      this._needMigration = false;
    } finally {
      // Set the flag to false even if the migration is failed.
      this._isMigrating = false;
    }
  }

  @flow
  *changeKeyRingName(
    vaultId: string,
    name: string,
    nameByChain?: Record<string, string>
  ) {
    let nameByChainStr: string | undefined;

    if (nameByChain) {
      try {
        nameByChainStr = JSON.stringify(nameByChain);
      } catch {
        nameByChainStr = undefined;
      }
    }
    const msg = new ChangeKeyRingNameMsg(vaultId, name, nameByChainStr);
    const result = yield* toGenerator(
      this.requester.sendMessage(BACKGROUND_PORT, msg)
    );
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  @flow
  *deleteKeyRing(vaultId: string, password: string) {
    const msg = new DeleteKeyRingMsg(vaultId, password);
    const result = yield* toGenerator(this.sendIdentityMessage(msg));
    ++this.publicationEpoch;
    this._status = result.status;
    this._keyInfos = result.keyInfos;

    this.eventDispatcher.dispatchEvent("keplr_keystorechange");
  }

  async exportKeyRingDatas(password: string): Promise<ExportKeyRingData[]> {
    return await this.requester.sendMessage(
      BACKGROUND_PORT,
      new ExportKeyRingDataMsg(password)
    );
  }

  async changeUserPassword(
    prevUserPassword: string,
    newUserPassword: string
  ): Promise<void> {
    const msg = new ChangeUserPasswordMsg(prevUserPassword, newUserPassword);
    return await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }

  async checkLegacyKeyRingPassword(password: string): Promise<void> {
    const msg = new CheckLegacyKeyRingPasswordMsg(password);
    return await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }

  async checkPassword(password: string): Promise<boolean> {
    const msg = new CheckPasswordMsg(password);
    return await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }

  async searchKeyRings(searchText: string): Promise<KeyInfo[]> {
    const msg = new SearchKeyRingsMsg(searchText);
    return await this.requester.sendMessage(BACKGROUND_PORT, msg);
  }
}
