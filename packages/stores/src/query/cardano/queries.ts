import { CardanoBalanceRegistry } from "./balance-registry";
import { CardanoTokenBalanceRegistry } from "./token-balance-registry";
import { CardanoHistoryStore, CardanoHistoryReader } from "./history";
import { action, makeObservable, observable, runInAction } from "mobx";
import type {
  CardanoFinancialContext,
  CardanoFinancialRead,
  CardanoFinancialSnapshot,
} from "./types";

/** Separate from Cosmos QueriesStore: no SDK, credentials, or HTTP in foreground. */
export class CardanoQueriesStore {
  @observable.ref snapshot: CardanoFinancialSnapshot | undefined = undefined;
  @observable state: "idle" | "loading" | "ready" | "error" = "idle";
  @observable error: string | undefined = undefined;
  @observable isSuspended = false;
  private context?: CardanoFinancialContext;
  private sequence = 0;
  readonly history: CardanoHistoryStore;
  readonly balanceRegistry = new CardanoBalanceRegistry(this);
  readonly tokenBalanceRegistry = new CardanoTokenBalanceRegistry(this);
  constructor(
    private readonly read: CardanoFinancialRead,
    historyRead?: CardanoHistoryReader
  ) {
    this.history = new CardanoHistoryStore(historyRead);
    makeObservable(this);
  }

  @action
  setContext(context: CardanoFinancialContext | undefined): void {
    if (
      !this.isSuspended &&
      JSON.stringify(this.context) === JSON.stringify(context)
    )
      return;
    this.isSuspended = false;
    this.sequence++;
    this.history.setContext(context);
    this.context = context ? { ...context } : undefined;
    runInAction(() => {
      this.snapshot = undefined;
      this.error = undefined;
      this.state = context ? "loading" : "idle";
    });
    if (context) void this.refresh();
  }
  @action
  suspend(): void {
    if (!this.context || this.isSuspended) return;
    this.isSuspended = true;
    this.sequence++;
    this.history.suspend();
    this.snapshot = undefined;
    this.error = undefined;
    this.state = "idle";
  }
  async refresh(): Promise<void> {
    const context = this.context;
    if (!context || this.isSuspended) return;
    const sequence = ++this.sequence;
    runInAction(() => {
      this.snapshot = undefined;
      this.error = undefined;
      this.state = "loading";
    });
    try {
      const snapshot = await this.read(context.chainId);
      if (sequence !== this.sequence) return;
      if (
        snapshot.owner.vaultId !== context.vaultId ||
        snapshot.owner.fullChainId !== context.chainId ||
        snapshot.owner.accountIndex !== context.accountIndex ||
        snapshot.address !== context.address
      )
        throw new Error("Owner mismatch");
      runInAction(() => {
        this.snapshot = snapshot;
        this.state = "ready";
      });
    } catch {
      if (sequence !== this.sequence) return;
      runInAction(() => {
        this.snapshot = undefined;
        this.state = "error";
        this.error = "Balance unavailable. Please retry.";
      });
    }
  }
  dispose(): void {
    this.setContext(undefined);
  }
}
