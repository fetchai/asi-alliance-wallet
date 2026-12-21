import type { Cardano, ChainHistoryProvider } from "@cardano-sdk/core";

/** Authoritative provider pages, never the SDK history subject's initial seed. */
export class CardanoTxHistoryLoader {
  private transactions: Cardano.HydratedTx[] = [];
  private more = true;
  private readonly lastBlocks = new Map<
    number,
    { at: number; txs: Cardano.HydratedTx[] }
  >();
  constructor(
    private readonly provider: Pick<
      ChainHistoryProvider,
      "transactionsByAddresses"
    >,
    private readonly addresses: Cardano.PaymentAddress[],
    private readonly pageSize = 20
  ) {}
  private async page(upperBound?: Cardano.BlockNo) {
    const args = {
      addresses: this.addresses,
      pagination: { startAt: 0, limit: this.pageSize, order: "desc" as const },
      blockRange: upperBound === undefined ? undefined : { upperBound },
    };
    const fetched = (await this.provider.transactionsByAddresses(args))
      .pageResults;
    if (!fetched.length) return { txs: [], more: false };
    const block = Number(fetched[fetched.length - 1].blockHeader.blockNo);
    let last = this.lastBlocks.get(block);
    if (!last || Date.now() - last.at >= 30000) {
      const txs = (
        await this.provider.transactionsByAddresses({
          ...args,
          pagination: { startAt: 0, limit: 100, order: "desc" },
          blockRange: {
            lowerBound: block as Cardano.BlockNo,
            upperBound: block as Cardano.BlockNo,
          },
        })
      ).pageResults;
      last = { at: Date.now(), txs };
      this.lastBlocks.set(block, last);
      while (this.lastBlocks.size > 200)
        this.lastBlocks.delete(this.lastBlocks.keys().next().value as number);
    }
    return {
      txs: deduplicateHistory([...fetched, ...last.txs]),
      more: fetched.length >= this.pageSize,
    };
  }
  async refresh() {
    const page = await this.page();
    const intersection = page.txs.find((tx) =>
      this.transactions.some(
        (old) =>
          old.id === tx.id && old.blockHeader.hash === tx.blockHeader.hash
      )
    );
    const oldIndex = intersection
      ? this.transactions.findIndex((tx) => tx.id === intersection.id)
      : -1;
    this.transactions = deduplicateHistory([
      ...page.txs,
      ...(oldIndex >= 0 ? this.transactions.slice(oldIndex + 1) : []),
    ]);
    this.more = oldIndex >= 0 ? this.more : page.more;
    return { transactions: this.transactions, mightHaveMore: this.more };
  }
  async loadMore() {
    if (!this.transactions.length) return this.refresh();
    if (!this.more)
      return { transactions: this.transactions, mightHaveMore: false };
    const block = Number(
      this.transactions[this.transactions.length - 1].blockHeader.blockNo
    );
    if (block <= 0) {
      this.more = false;
      return { transactions: this.transactions, mightHaveMore: false };
    }
    const page = await this.page((block - 1) as Cardano.BlockNo);
    this.transactions = deduplicateHistory([...this.transactions, ...page.txs]);
    this.more = page.more;
    return { transactions: this.transactions, mightHaveMore: this.more };
  }
}
export function deduplicateHistory(
  txs: readonly Cardano.HydratedTx[]
): Cardano.HydratedTx[] {
  return [
    ...new Map(txs.map((tx) => [String(tx.id).toLowerCase(), tx])).values(),
  ].sort(
    (a, b) =>
      Number(b.blockHeader.slot) - Number(a.blockHeader.slot) ||
      b.index - a.index
  );
}
