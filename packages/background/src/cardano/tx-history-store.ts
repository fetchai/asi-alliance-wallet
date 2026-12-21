import type { KVStore } from "@keplr-wallet/common";
import type { CardanoTxHistoryItem } from "./messages";
import type { TransactionOwner } from "./transaction-types";
export const CARDANO_TX_HISTORY_STORE_VERSION = 4;
export interface CardanoTxHistorySnapshot {
  items: CardanoTxHistoryItem[];
  mightHaveMore: boolean;
  savedAt: number;
}
export class CardanoTxHistoryStore {
  constructor(
    private readonly kvStore: KVStore,
    private readonly maxItems = 1000
  ) {}
  private key(owner: TransactionOwner): string {
    return `cardano.txHistory.v${CARDANO_TX_HISTORY_STORE_VERSION}:${JSON.stringify(
      [owner.vaultId, owner.fullChainId, owner.accountIndex]
    )}`;
  }
  async get(
    owner: TransactionOwner
  ): Promise<CardanoTxHistorySnapshot | undefined> {
    const value = await this.kvStore.get<CardanoTxHistorySnapshot>(
      this.key(owner)
    );
    if (
      !value ||
      !Array.isArray(value.items) ||
      typeof value.mightHaveMore !== "boolean" ||
      !Number.isSafeInteger(value.savedAt)
    )
      return undefined;
    if (
      value.items.some(
        (i) =>
          !i ||
          !/^[a-f0-9]{64}$/.test(i.id) ||
          !["pending", "confirmed", "unknown", "failed"].includes(i.status)
      )
    )
      return undefined;
    return { ...value, items: value.items.slice(0, this.maxItems) };
  }
  async set(
    owner: TransactionOwner,
    snapshot: CardanoTxHistorySnapshot
  ): Promise<void> {
    const items = [
      ...new Map(snapshot.items.map((item) => [item.id, item])).values(),
    ]
      .sort(
        (a, b) =>
          (b.timestamp || 0) - (a.timestamp || 0) || b.id.localeCompare(a.id)
      )
      .slice(0, this.maxItems);
    await this.kvStore.set(this.key(owner), { ...snapshot, items });
  }
}
