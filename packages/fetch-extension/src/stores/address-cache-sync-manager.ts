import { autorun, makeObservable, observable, runInAction } from "mobx";
import { BACKGROUND_PORT, MessageRequester } from "@keplr-wallet/router";
import {
  GetCosmosKeysForEachVaultSettledMsg,
  KeyInfo,
} from "@keplr-wallet/background";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import { InExtensionMessageRequester } from "@keplr-wallet/router-extension";
import { AddressCacheStore, AddressRows } from "../utils/address-cache-store";
import {
  beginWalletAddressRows,
  walletPickerContextKey,
} from "../utils/wallet-picker-address-sync";
import { isPureEvmChain } from "../utils/filters";
import { runWalletPickerAddressSyncAttempt } from "../pages-new/keyring-dev/run-wallet-picker-address-sync";

type ChainProjection = {
  acceptedRevision?: number;
  current: {
    chainId: string;
    features?: string[];
    bip44?: { coinType: number };
    evm?: unknown;
  };
};
type Context = {
  key: string;
  infos: KeyInfo[];
  chainId: string;
  cardano: boolean;
  isEvm: boolean;
};

export class AddressCacheSyncManager {
  readonly cache = new AddressCacheStore();
  @observable loading = false;
  @observable attempts = 0;
  private epoch = 0;
  private context: Context | undefined;
  private stopObserver: (() => void) | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pending = false;
  private disposed = false;
  constructor(
    private readonly chains: ChainProjection,
    private readonly keyring: KeyRingStore,
    private readonly requester: MessageRequester = new InExtensionMessageRequester(),
    private readonly retryDelay = 1500,
    private readonly maximumAttempts = 3,
    private readonly repairSelected?: () => Promise<unknown>
  ) {
    makeObservable(this);
    this.start();
  }
  get rows(): AddressRows {
    return this.cache.rows;
  }
  get canRetry(): boolean {
    return (
      !this.pending && this.attempts < this.maximumAttempts && !!this.context
    );
  }
  start(): void {
    if (this.stopObserver) return;
    this.disposed = false;
    this.stopObserver = autorun(() => {
      if (!this.keyring.isInitialized || this.keyring.status !== "unlocked") {
        this.invalidate(true);
        return;
      }
      const chain = this.chains.current;
      const infos = this.keyring.keyInfos;
      const isEvm = isPureEvmChain(chain);
      const key =
        walletPickerContextKey(chain.chainId, infos, this.keyring.status) +
        JSON.stringify([
          chain.features,
          chain.bip44,
          this.chains.acceptedRevision,
          isEvm,
        ]);
      if (key === this.context?.key) return;
      this.invalidate();
      this.context = {
        key,
        infos: [...infos],
        chainId: chain.chainId,
        cardano: !!chain.features?.includes("cardano"),
        isEvm,
      };
      runInAction(() => {
        this.attempts = 0;
      });
      void this.repairSelected?.().catch(() => undefined);
      void this.read();
    });
  }
  invalidate(clear = false): void {
    ++this.epoch;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.context = undefined;
    this.pending = false;
    runInAction(() => {
      this.loading = false;
    });
    this.cache.invalidate(clear);
  }
  async retry(): Promise<void> {
    if (!this.canRetry) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    await this.read();
  }
  private async read(): Promise<void> {
    const context = this.context;
    if (
      !context ||
      this.disposed ||
      this.pending ||
      this.attempts >= this.maximumAttempts
    )
      return;
    const epoch = this.epoch;
    const canCommit = () =>
      !this.disposed &&
      epoch === this.epoch &&
      this.context?.key === context.key &&
      this.keyring.status === "unlocked";
    this.pending = true;
    runInAction(() => {
      this.loading = true;
      ++this.attempts;
    });
    const previous = this.cache.get(context.key);
    this.cache.publish(
      context.key,
      beginWalletAddressRows(context.infos, previous, context.cardano)
    );
    try {
      await runWalletPickerAddressSyncAttempt({
        ...context,
        previous,
        load: () =>
          this.requester.sendMessage(
            BACKGROUND_PORT,
            new GetCosmosKeysForEachVaultSettledMsg(
              context.chainId,
              context.infos.map((info) => info.id)
            )
          ),
        canCommit,
        publish: (rows) => this.cache.publish(context.key, rows),
      });
    } catch {
      if (canCommit()) {
        const rows = Object.fromEntries(
          Object.entries(this.cache.rows).map(([id, row]) => [
            id,
            row.state === "unsupported"
              ? row
              : {
                  ...row,
                  state: row.address ? ("stale" as const) : ("error" as const),
                },
          ])
        );
        this.cache.publish(context.key, rows);
      }
    } finally {
      if (canCommit()) {
        this.pending = false;
        runInAction(() => {
          this.loading = false;
        });
        if (
          Object.values(this.rows).some(
            (row) => row.state === "error" || row.state === "stale"
          ) &&
          this.attempts < this.maximumAttempts
        ) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            void this.read();
          }, this.retryDelay);
        }
      }
    }
  }
  dispose(): void {
    this.disposed = true;
    this.stopObserver?.();
    this.stopObserver = undefined;
    this.invalidate(true);
  }
}
