import { action, computed, flow, makeObservable, observable } from "mobx";
import {
  AppCurrency,
  Keplr,
  SupportedPaymentType,
  StdFee,
  KeplrSignOptions,
} from "@keplr-wallet/types";
import { ChainGetter } from "../chain";
import { DenomHelper, KVStore, toGenerator } from "@keplr-wallet/common";
import { MakeTxResponse } from "./types";
import { AccountSharedContext } from "./context";
import { Int } from "@keplr-wallet/unit";

export enum WalletStatus {
  NotInit = "NotInit",
  Loading = "Loading",
  Loaded = "Loaded",
  NotExist = "NotExist",
  Rejected = "Rejected",
}

export interface MsgOpt {
  readonly type: string;
  readonly gas: number;
}

export interface AccountSetOpts {
  readonly suggestChain: boolean;
  readonly suggestChainFn?: (
    keplr: Keplr,
    chainInfo: ReturnType<ChainGetter["getChain"]>
  ) => Promise<void>;
  readonly autoInit: boolean;
}

export class AccountSetBase {
  @observable
  protected _walletVersion: string | undefined = undefined;

  @observable
  protected _walletStatus: WalletStatus = WalletStatus.NotInit;

  @observable.ref
  protected _rejectionReason: Error | undefined = undefined;

  @observable
  protected _name: string = "";

  @observable
  protected _bech32Address: string = "";
  @observable
  protected _ethereumHexAddress: string = "";
  @observable
  protected _starknetHexAddress: string = "";
  @observable
  protected _bitcoinAddress:
    | {
        bech32Address: string;
        paymentType: SupportedPaymentType;
        masterFingerprintHex?: string;
        derivationPath?: string;
      }
    | undefined = undefined;
  @observable
  protected _customSequence: Int = new Int(0);

  @observable
  protected _isNanoLedger: boolean = false;
  @observable
  protected _isKeystone: boolean = false;

  @observable
  protected _txTypeInProgress: string = "";

  @observable
  protected _broadcastInProgress: boolean = false;

  @observable
  protected _txInProgress: string = "";

  protected _pubKey: Uint8Array;

  protected hasInited = false;
  private initSequence = 0;

  protected sendTokenFns: ((
    amount: string,
    currency: AppCurrency,
    recipient: string,
    memo: string,
    stdFee: Partial<StdFee>,
    signOptions?: KeplrSignOptions,
    onTxEvents?:
      | ((tx: any) => void)
      | {
          onBroadcastFailed?: (e?: Error) => void;
          onBroadcasted?: (txHash: Uint8Array) => void;
          onFulfill?: (tx: any) => void;
        }
  ) => Promise<boolean>)[] = [];

  protected makeSendTokenTxFns: ((
    amount: string,
    currency: AppCurrency,
    recipient: string
  ) => MakeTxResponse | undefined)[] = [];

  constructor(
    protected readonly eventListener: {
      addEventListener: (type: string, fn: () => unknown) => void;
      removeEventListener: (type: string, fn: () => unknown) => void;
    },
    protected readonly chainGetter: ChainGetter,
    protected readonly chainId: string,
    protected readonly opts: AccountSetOpts,
    protected readonly sharedContext: AccountSharedContext,
    protected readonly kvStore: KVStore
  ) {
    makeObservable(this);

    this._pubKey = new Uint8Array();

    if (opts.autoInit) {
      this.init();
    }
  }

  getKeplr(): Promise<Keplr | undefined> {
    return this.sharedContext.getKeplr();
  }

  registerSendTokenFn(
    fn: (
      amount: string,
      currency: AppCurrency,
      recipient: string,
      memo: string,
      stdFee: Partial<StdFee>,
      signOptions?: KeplrSignOptions,
      onTxEvents?:
        | ((tx: any) => void)
        | {
            onBroadcasted?: (txHash: Uint8Array) => void;
            onFulfill?: (tx: any) => void;
          }
    ) => Promise<boolean>
  ) {
    this.sendTokenFns.push(fn);
  }

  registerMakeSendTokenFn(
    fn: (
      amount: string,
      currency: AppCurrency,
      recipient: string
    ) => MakeTxResponse | undefined
  ) {
    this.makeSendTokenTxFns.push(fn);
  }

  protected async enable(chainId: string): Promise<void> {
    const modularChainInfo = this.chainGetter.getModularChain(chainId);

    if ("cosmos" in modularChainInfo) {
      if (this.opts.suggestChain) {
        const keplr = await this.sharedContext.getKeplr();
        if (this.opts.suggestChainFn) {
          await this.sharedContext.suggestChain(async () => {
            if (keplr && this.opts.suggestChainFn) {
              await this.opts.suggestChainFn(
                keplr,
                this.chainGetter.getChain(chainId)
              );
            }
          });
        } else {
          await this.sharedContext.suggestChain(async () => {
            if (keplr) {
              await keplr.experimentalSuggestChain(
                this.chainGetter.getChain(chainId).embedded
              );
            }
          });
        }
      }
    }
    await this.sharedContext.enable(chainId);
  }

  protected async suggestChain(
    keplr: Keplr,
    chainInfo: ReturnType<ChainGetter["getChain"]>
  ): Promise<void> {
    await keplr.experimentalSuggestChain(chainInfo.embedded);
  }

  private readonly handleInit = () => this.init();

  @flow
  public *init() {
    const initSequence = ++this.initSequence;
    const isCurrent = () => initSequence === this.initSequence;
    // If wallet status is not exist, there is no need to try to init because it always fails.
    if (this.walletStatus === WalletStatus.NotExist) {
      return;
    }

    // If the store has never been initialized, add the event listener.
    if (!this.hasInited) {
      // If key store in the keplr extension is changed, this event will be dispatched.
      this.eventListener.addEventListener(
        "keplr_keystorechange",
        this.handleInit
      );
    }
    this.hasInited = true;

    // Set wallet status as loading whenever try to init.
    this._walletStatus = WalletStatus.Loading;

    const keplr = yield* toGenerator(this.sharedContext.getKeplr());
    if (!isCurrent()) return;
    if (!keplr) {
      this._walletStatus = WalletStatus.NotExist;
      return;
    }

    this._walletVersion = keplr.version;

    try {
      yield this.enable(this.chainId);
    } catch (e) {
      if (!isCurrent()) return;
      console.log(e);
      this._walletStatus = WalletStatus.Rejected;
      this._rejectionReason = e;
      return;
    }

    if (!isCurrent()) return;
    const isStarknet =
      "starknet" in this.chainGetter.getModularChain(this.chainId);
    const isBitcoin =
      "bitcoin" in this.chainGetter.getModularChain(this.chainId);

    yield this.sharedContext.getKeyMixed(
      this.chainId,
      isStarknet,
      isBitcoin,
      async (res) => {
        if (!isCurrent()) return;
        if (res.status === "fulfilled") {
          const key = res.value;
          if ("bech32Address" in key) {
            const savedTxnNonce =
              (await this.kvStore.get<any>(
                `extension_txn_nonce-${key.bech32Address}-${this.chainId}`
              )) || 0;
            if (!isCurrent()) return;
            this._bech32Address = key.bech32Address;
            this._ethereumHexAddress = key.ethereumHexAddress;
            this._starknetHexAddress = "";
            this._bitcoinAddress = undefined;
            this._isNanoLedger = key.isNanoLedger;
            this._isKeystone = key.isKeystone;
            this._name = key.name;
            this._pubKey = key.pubKey;
            this._customSequence = new Int(savedTxnNonce);
          } else if ("paymentType" in key) {
            this._bech32Address = "";
            this._ethereumHexAddress = "";
            this._starknetHexAddress = "";
            this._bitcoinAddress = {
              bech32Address: key.address,
              paymentType: key.paymentType,
              masterFingerprintHex: key.masterFingerprintHex,
              derivationPath: key.derivationPath,
            };
            this._isNanoLedger = key.isNanoLedger;
            this._isKeystone = false;
            this._name = key.name;
            this._pubKey = key.pubKey;
          } else {
            this._bech32Address = "";
            this._ethereumHexAddress = "";
            this._starknetHexAddress = key.hexAddress;
            this._bitcoinAddress = undefined;
            this._isNanoLedger = key.isNanoLedger;
            this._isKeystone = false;
            this._name = key.name;
            this._pubKey = key.pubKey;
          }

          // Set the wallet status as loaded after getting all necessary infos.
          this._walletStatus = WalletStatus.Loaded;
        } else {
          // Caught error loading key
          // Reset properties, and set status to Rejected
          this._bech32Address = "";
          this._ethereumHexAddress = "";
          this._starknetHexAddress = "";
          this._bitcoinAddress = undefined;
          this._isNanoLedger = false;
          this._isKeystone = false;
          this._name = "";
          this._pubKey = new Uint8Array(0);

          this._walletStatus = WalletStatus.Rejected;
          this._rejectionReason = res.reason;
        }

        if (this._walletStatus !== WalletStatus.Rejected) {
          // Reset previous rejection error message
          this._rejectionReason = undefined;
        }
      }
    );
  }

  @action
  public disconnect(): void {
    ++this.initSequence;
    this._walletStatus = WalletStatus.NotInit;
    this.hasInited = false;
    this.eventListener.removeEventListener(
      "keplr_keystorechange",
      this.handleInit
    );
    this._bech32Address = "";
    this._ethereumHexAddress = "";
    this._starknetHexAddress = "";
    this._isNanoLedger = false;
    this._isKeystone = false;
    this._name = "";
    this._pubKey = new Uint8Array(0);
    this._rejectionReason = undefined;
  }

  get walletVersion(): string | undefined {
    return this._walletVersion;
  }

  @computed
  get isReadyToSendTx(): boolean {
    return (
      this.walletStatus === WalletStatus.Loaded && this.bech32Address !== ""
    );
  }

  /**
   * @deprecated Use `isReadyToSendTx`
   */
  @computed
  get isReadyToSendMsgs(): boolean {
    return (
      this.walletStatus === WalletStatus.Loaded && this.bech32Address !== ""
    );
  }

  makeSendTokenTx(
    amount: string,
    currency: AppCurrency,
    recipient: string
  ): MakeTxResponse {
    for (let i = 0; i < this.makeSendTokenTxFns.length; i++) {
      const fn = this.makeSendTokenTxFns[i];

      const res = fn(amount, currency, recipient);
      if (res) {
        return res;
      }
    }

    const denomHelper = new DenomHelper(currency.coinMinimalDenom);

    throw new Error(`Unsupported type of currency (${denomHelper.type})`);
  }
  async sendToken(
    amount: string,
    currency: AppCurrency,
    recipient: string,
    memo: string = "",
    stdFee: Partial<StdFee> = {},
    signOptions?: KeplrSignOptions,
    onTxEvents?:
      | ((tx: any) => void)
      | {
          onBroadcasted?: (txHash: Uint8Array) => void;
          onFulfill?: (tx: any) => void;
        }
  ) {
    for (let i = 0; i < this.sendTokenFns.length; i++) {
      const fn = this.sendTokenFns[i];

      if (
        await fn(
          amount,
          currency,
          recipient,
          memo,
          stdFee,
          signOptions,
          onTxEvents
        )
      ) {
        return;
      }
    }

    const denomHelper = new DenomHelper(currency.coinMinimalDenom);

    throw new Error(`Unsupported type of currency (${denomHelper.type})`);
  }

  get walletStatus(): WalletStatus {
    return this._walletStatus;
  }

  get rejectionReason(): Error | undefined {
    return this._rejectionReason;
  }

  get name(): string {
    return this._name;
  }

  get bech32Address(): string {
    return this._bech32Address;
  }

  get customSequence(): Int {
    return this._customSequence;
  }

  get pubKey(): Uint8Array {
    return this._pubKey.slice();
  }

  get isNanoLedger(): boolean {
    return this._isNanoLedger;
  }

  get isKeystone(): boolean {
    return this._isKeystone;
  }

  /**
   * Returns the tx type in progress waiting to be committed.
   * If there is no tx type in progress, this returns an empty string ("").
   */
  get txTypeInProgress(): string {
    return this._txTypeInProgress;
  }

  get txInProgress(): string {
    return this._txInProgress;
  }

  get broadcastInProgress(): boolean {
    return this._broadcastInProgress;
  }

  /**
   * @deprecated Use `txTypeInProgress`
   */
  get isSendingMsg(): string | boolean {
    return this.txTypeInProgress;
  }

  get hasEthereumHexAddress(): boolean {
    const chainInfo = this.chainGetter.getChain(this.chainId);
    return (
      chainInfo.evm != null ||
      chainInfo.bip44.coinType === 60 ||
      !!chainInfo.features?.includes("eth-address-gen") ||
      !!chainInfo.features?.includes("eth-key-sign")
    );
  }

  get ethereumHexAddress(): string {
    return this._ethereumHexAddress;
  }

  get starknetHexAddress(): string {
    return this._starknetHexAddress;
  }

  @action
  setCustomNonce(nonce: Int): void {
    let newNonce = new Int(0);
    if (nonce.gt(this._customSequence)) {
      newNonce = nonce;
    } else {
      newNonce = this._customSequence;
    }
    this._customSequence = newNonce;
    this.saveNonce();
  }

  @action
  increaseCustomSequence(): void {
    this._customSequence = this._customSequence.add(new Int(1));
    this.saveNonce();
  }

  @flow
  *saveNonce() {
    yield this.kvStore.set<any>(
      `extension_txn_nonce-${this._bech32Address}-${this.chainId}`,
      JSON.parse(JSON.stringify(this._customSequence.toString()))
    );
  }

  @action
  resetCustomNonce(nonce: Int): void {
    this._customSequence = nonce;
    this.saveNonce();
  }

  get bitcoinAddress():
    | {
        bech32Address: string;
        paymentType: SupportedPaymentType;
        masterFingerprintHex?: string;
        derivationPath?: string;
      }
    | undefined {
    return this._bitcoinAddress;
  }
}

export class AccountSetBaseSuper extends AccountSetBase {
  constructor(...params: ConstructorParameters<typeof AccountSetBase>) {
    super(...params);

    makeObservable(this);
  }

  @action
  setTxTypeInProgress(type: string): void {
    this._txTypeInProgress = type;
  }

  @action
  setBroadcastInProgress(value: boolean): void {
    this._broadcastInProgress = value;
  }

  @action
  setTxInProgress(type: string): void {
    this._txInProgress = type;
  }
}
