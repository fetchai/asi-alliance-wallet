import type { CardanoFinancialOwner } from "./financial-read";
import type {
  CardanoHistoryState,
  CardanoTxHistoryItem,
  CardanoTxHistoryResponse,
} from "./messages";
import type { CardanoTxHistoryStore } from "./tx-history-store";

export interface CardanoHistoryReadSession {
  read: (
    more: boolean,
    assertActive: () => void
  ) => Promise<{ items: CardanoTxHistoryItem[]; mightHaveMore: boolean }>;
}
export interface CardanoHistoryHost {
  owner: () => Readonly<CardanoFinancialOwner>;
  receipts: (visible: boolean) => Promise<CardanoTxHistoryItem[]>;
  open: (
    owner: Readonly<CardanoFinancialOwner>,
    assertActive: () => void
  ) => Promise<CardanoHistoryReadSession>;
  limited: (error: unknown) => boolean;
}
/** Sole background read controller. Foreground visible poll requests drive work;
 * there is no background polling timer or seed observable to outlive a revoke. */
export class CardanoHistoryController {
  private epoch = 0;
  private ownerKey?: string;
  private session?: CardanoHistoryReadSession;
  private lastRead?: {
    more: boolean;
    visible: boolean;
    promise: Promise<CardanoTxHistoryResponse>;
  };
  private readonly cooldown = new Map<string, number>();
  private cancelFlight?: () => void;
  constructor(
    private readonly host: CardanoHistoryHost,
    private readonly store?: CardanoTxHistoryStore,
    private readonly deadlineMs = 10000
  ) {}
  invalidate(): void {
    this.cancelFlight?.();
    this.cancelFlight = undefined;
    this.epoch++;
    this.ownerKey = undefined;
    this.session = undefined;
    this.lastRead = undefined;
    this.cooldown.clear();
  }
  read(
    chainId: string,
    more = false,
    visible = true
  ): Promise<CardanoTxHistoryResponse> {
    const owner = this.host.owner();
    if (owner.fullChainId !== chainId)
      return Promise.reject(new Error("Cardano history chain mismatch"));
    const key = JSON.stringify(owner);
    if (key !== this.ownerKey) {
      this.invalidate();
      this.ownerKey = key;
    }
    const previous = this.lastRead;
    if (previous?.more === more && previous.visible === visible)
      return previous.promise;
    const epoch = this.epoch;
    const checkOwner = () => {
      if (epoch !== this.epoch || JSON.stringify(this.host.owner()) !== key)
        throw new Error("Cardano history owner revoked");
    };
    const run = async () => {
      checkOwner();
      return this.runRead(owner, more, visible, checkOwner);
    };
    // Reads share a session and its pagination cursor, so run them in order.
    const promise = (
      previous ? previous.promise.then(run, run) : run()
    ).finally(() => {
      if (this.lastRead?.promise === promise) this.lastRead = undefined;
    });
    this.lastRead = { more, visible, promise };
    return promise;
  }

  private runRead(
    owner: Readonly<CardanoFinancialOwner>,
    more: boolean,
    visible: boolean,
    checkOwner: () => void
  ): Promise<CardanoTxHistoryResponse> {
    let active = true;
    const check = () => {
      checkOwner();
      if (!active) throw new Error("Cardano history operation retired");
    };
    let fallbackItems: CardanoTxHistoryItem[] = [];
    let fallbackMore = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: () => void = () => undefined;
    const deadline = new Promise<CardanoTxHistoryResponse>(
      (resolve, reject) => {
        cancel = () => {
          active = false;
          if (timer) clearTimeout(timer);
          reject(new Error("Cardano history owner revoked"));
        };
        timer = setTimeout(() => {
          try {
            checkOwner();
            active = false;
            this.session = undefined;
            resolve({
              owner: { ...owner },
              items: fallbackItems,
              state: "provider_unavailable",
              isSettled: false,
              mightHaveMore: fallbackMore,
              hasDegradedItems: fallbackItems.some((item) => !!item.isDegraded),
              error: "Transaction history timed out. Please retry.",
            });
          } catch (error) {
            reject(error);
          }
        }, this.deadlineMs);
      }
    );
    this.cancelFlight = cancel;
    const work = this.execute(
      owner,
      more,
      visible,
      check,
      (items, receipts, hasMore) => {
        fallbackItems = mergeHistoryItems(items, receipts);
        fallbackMore = hasMore;
      }
    );
    return Promise.race([work, deadline]).finally(() => {
      active = false;
      if (timer) clearTimeout(timer);
      if (this.cancelFlight === cancel) this.cancelFlight = undefined;
    });
  }
  private async execute(
    owner: Readonly<CardanoFinancialOwner>,
    more: boolean,
    visible: boolean,
    check: () => void,
    remember: (
      items: CardanoTxHistoryItem[],
      receipts: CardanoTxHistoryItem[],
      more: boolean
    ) => void
  ): Promise<CardanoTxHistoryResponse> {
    // Preserve durable receipts before any status lookup can stall.
    let receipts = await this.host.receipts(false);
    check();
    remember([], receipts, true);
    const cached = await this.store?.get(owner);
    check();
    remember(cached?.items || [], receipts, cached?.mightHaveMore ?? true);
    const response = (
      items: CardanoTxHistoryItem[],
      state: CardanoHistoryState,
      settled: boolean,
      mightHaveMore: boolean,
      error?: string
    ): CardanoTxHistoryResponse => {
      check();
      const merged = mergeHistoryItems(items, receipts);
      return {
        owner: { ...owner },
        items: merged,
        state,
        isSettled: settled,
        mightHaveMore,
        hasDegradedItems: merged.some((i) => !!i.isDegraded),
        error,
      };
    };
    if (!visible)
      return response(
        cached?.items || [],
        "stale",
        false,
        cached?.mightHaveMore ?? true
      );
    try {
      receipts = await this.host.receipts(true);
      check();
      remember(cached?.items || [], receipts, cached?.mightHaveMore ?? true);
      if (!this.session) {
        const session = await this.host.open(owner, check);
        check();
        this.session = session;
      }
      const page = await this.session.read(more, check);
      check();
      await this.store?.set(owner, {
        items: page.items,
        mightHaveMore: page.mightHaveMore,
        savedAt: Date.now(),
      });
      check();
      const merged = mergeHistoryItems(page.items, receipts);
      return response(
        page.items,
        merged.length ? "ready_with_data" : "empty_valid",
        true,
        page.mightHaveMore
      );
    } catch (error) {
      check();
      this.session = undefined;
      return response(
        cached?.items || [],
        this.host.limited(error)
          ? "blockfrost_rate_limited"
          : "provider_unavailable",
        false,
        cached?.mightHaveMore ?? true,
        "Transaction history unavailable. Please retry."
      );
    }
  }
  async tracked(
    chainId: string,
    id: string
  ): Promise<{
    state: CardanoHistoryState;
    txStatus: "pending" | "confirmed" | "not_found" | "rejected";
  }> {
    const txId = id.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(txId))
      throw new Error("Invalid Cardano transaction id");
    const ownerKey = JSON.stringify(this.host.owner());
    const key = ownerKey + ":" + txId;
    let res = await this.read(chainId);
    const current = () => {
      if (JSON.stringify(this.host.owner()) !== ownerKey)
        throw new Error("Cardano history owner revoked");
    };
    const found = () => res.items.find((i) => i.id.toLowerCase() === txId);
    let item = found();
    if (
      !item &&
      res.isSettled &&
      res.mightHaveMore &&
      Date.now() >= (this.cooldown.get(key) || 0)
    ) {
      let pages = 0;
      while (!item && res.isSettled && res.mightHaveMore && pages < 5) {
        res = await this.read(chainId, true);
        current();
        pages++;
        item = found();
      }
      if (!item && res.isSettled && (!res.mightHaveMore || pages >= 5)) {
        this.cooldown.set(key, Date.now() + 30000);
        while (this.cooldown.size > 200)
          this.cooldown.delete(this.cooldown.keys().next().value as string);
      }
    }
    current();
    if (item?.status === "confirmed") this.cooldown.delete(key);
    return {
      state: res.state,
      txStatus:
        item?.status === "confirmed"
          ? "confirmed"
          : item?.status === "failed"
          ? "rejected"
          : item || !res.isSettled || res.mightHaveMore
          ? "pending"
          : "not_found",
    };
  }
}
export function mergeHistoryItems(
  chain: readonly CardanoTxHistoryItem[],
  receipts: readonly CardanoTxHistoryItem[]
): CardanoTxHistoryItem[] {
  const map = new Map(receipts.map((i) => [i.id.toLowerCase(), i]));
  for (const item of chain) {
    const id = item.id.toLowerCase();
    map.set(id, { ...map.get(id), ...item, id });
  }
  return [...map.values()].sort(
    (a, b) =>
      Number(b.status === "pending" || b.status === "unknown") -
        Number(a.status === "pending" || a.status === "unknown") ||
      (b.timestamp || 0) - (a.timestamp || 0) ||
      b.id.localeCompare(a.id)
  );
}
