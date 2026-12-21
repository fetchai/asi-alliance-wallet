import { observable, makeObservable, runInAction } from "mobx";

export type WalletAddressRow = {
  vaultId: string;
  address: string;
  state: "loading" | "ready" | "stale" | "error" | "unsupported";
};
export type AddressRows = Record<string, WalletAddressRow>;

/** A root-owned UI projection, never a wallet/selection or background cache owner. */
export class AddressCacheStore {
  @observable.ref rows: AddressRows = {};
  private snapshots = new Map<string, AddressRows>();
  constructor() {
    makeObservable(this);
  }
  get(context: string): AddressRows {
    return this.snapshots.get(context) ?? {};
  }
  publish(context: string, rows: AddressRows): void {
    runInAction(() => {
      this.snapshots.set(context, rows);
      // Bound memory across arbitrary chains/metadata/name changes.
      if (this.snapshots.size > 16)
        this.snapshots.delete(this.snapshots.keys().next().value as string);
      this.rows = rows;
    });
  }
  invalidate(clear = false): void {
    runInAction(() => {
      if (clear) {
        this.snapshots.clear();
        this.rows = {};
      } else
        this.rows = Object.fromEntries(
          Object.entries(this.rows).map(([id, row]) => [
            id,
            { ...row, state: row.address ? "stale" : row.state },
          ])
        );
    });
  }
}
