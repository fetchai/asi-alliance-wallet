import { action, makeObservable, observable, runInAction } from "mobx";
import type { CardanoTxHistoryResponse } from "@keplr-wallet/background";
import type { CardanoFinancialContext } from "./types";
export type CardanoHistoryReader = (
  chainId: string,
  more: boolean,
  visible: boolean
) => Promise<CardanoTxHistoryResponse>;
/** Shares the root financial identity context; never derives a wallet or owns SDK state. */
export class CardanoHistoryStore {
  @observable.ref snapshot: CardanoTxHistoryResponse | undefined = undefined;
  @observable loading = false;
  @observable error: string | undefined = undefined;
  @observable.ref private context: CardanoFinancialContext | undefined =
    undefined;
  @observable isSuspended = false;
  private sequence = 0;
  private captureGeneration = 0;
  constructor(private readonly read?: CardanoHistoryReader) {
    makeObservable(this);
  }
  get contextKey(): string | undefined {
    return this.context && !this.isSuspended
      ? JSON.stringify(this.context)
      : undefined;
  }
  private semanticContext(
    context: CardanoFinancialContext | undefined
  ): string | undefined {
    return context
      ? JSON.stringify({
          vaultId: context.vaultId,
          chainId: context.chainId,
          accountIndex: context.accountIndex,
          address: context.address,
        })
      : undefined;
  }
  get captureKey(): string | undefined {
    return this.context && !this.isSuspended && this.snapshot
      ? this.captureGeneration +
          "|" +
          this.semanticContext(this.context) +
          "|" +
          JSON.stringify(this.snapshot.owner)
      : undefined;
  }
  @action
  setContext(context: CardanoFinancialContext | undefined): void {
    if (
      !this.isSuspended &&
      JSON.stringify(context) === JSON.stringify(this.context)
    )
      return;
    this.isSuspended = false;
    this.sequence++;
    if (this.semanticContext(this.context) !== this.semanticContext(context))
      this.captureGeneration++;
    this.context = context ? { ...context } : undefined;
    runInAction(() => {
      this.snapshot = undefined;
      this.error = undefined;
      this.loading = false;
    });
  }
  /** Readiness is provisional; only public identity is retained, never a snapshot. */
  @action
  suspend(): void {
    if (!this.context || this.isSuspended) return;
    this.isSuspended = true;
    this.sequence++;
    this.snapshot = undefined;
    this.error = undefined;
    this.loading = false;
  }
  async refresh(more = false, visible = true): Promise<void> {
    const context = this.context;
    if (!context || this.isSuspended || !this.read) return;
    const sequence = ++this.sequence;
    runInAction(() => {
      this.loading = true;
      this.error = undefined;
    });
    try {
      const response = await this.read(context.chainId, more, visible);
      if (sequence !== this.sequence) return;
      if (
        response.owner.vaultId !== context.vaultId ||
        response.owner.fullChainId !== context.chainId ||
        response.owner.accountIndex !== context.accountIndex
      )
        throw Error("History owner mismatch");
      runInAction(() => {
        this.snapshot = response;
        this.loading = false;
      });
    } catch {
      if (sequence !== this.sequence) return;
      runInAction(() => {
        this.snapshot = undefined;
        this.loading = false;
        this.error = "Transaction history unavailable. Please retry.";
      });
    }
  }
  dispose(): void {
    this.setContext(undefined);
  }
}
