import type { CardanoQueriesStore } from "./queries";
import { cardanoTokenBalance } from "./token-balance";
export const CARDANO_NATIVE_TOKEN_TYPE = "cardanonative";
export class CardanoTokenBalanceRegistry {
  constructor(private readonly store: CardanoQueriesStore) {}
  get balances() {
    return this.store.state === "ready"
      ? this.store.snapshot?.assets.map(cardanoTokenBalance) || []
      : [];
  }
  getBalance(assetId: string) {
    return this.balances.find((balance) => balance.asset.assetId === assetId);
  }
  refresh(): Promise<void> {
    return this.store.refresh();
  }
}
