import type { CardanoQueriesStore } from "./queries";
import type { CardanoKnownBalance } from "./balance";
/** Dedicated branch adapter: source ownership is shared, never another HTTP query. */
export class CardanoBalanceRegistry {
  constructor(private readonly store: CardanoQueriesStore) {}
  getBalance(chainId: string, address: string): CardanoKnownBalance {
    const snapshot = this.store.snapshot;
    const known =
      this.store.state === "ready" &&
      snapshot?.owner.fullChainId === chainId &&
      snapshot.address === address;
    return {
      quantity: known ? snapshot.available : undefined,
      known: !!known,
      coinMinimalDenom: "lovelace",
      coinDenom: "ADA",
      coinDecimals: 6,
    };
  }
  refresh(): Promise<void> {
    return this.store.refresh();
  }
}
