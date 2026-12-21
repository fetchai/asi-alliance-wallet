import React, { FunctionComponent, useEffect } from "react";
import { observer } from "mobx-react-lite";
import type { CardanoQueriesStore } from "@keplr-wallet/stores";

/** Decimal formatting never converts the integer quantity to a JS number. */
export function formatCardanoQuantity(
  quantity: string,
  decimals: number
): string {
  const padded = quantity.padStart(decimals + 1, "0");
  if (!decimals) return padded;
  const fractional = padded.slice(-decimals).replace(/0+$/, "");
  return padded.slice(0, -decimals) + (fractional ? "." + fractional : "");
}
export const CardanoFinancial: FunctionComponent<{
  store: CardanoQueriesStore;
}> = observer(({ store }) => {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState !== "hidden") await store.refresh();
      if (!stopped) timer = setTimeout(poll, 15000);
    };
    const resume = () => {
      if (document.visibilityState !== "hidden") void store.refresh();
    };
    timer = setTimeout(poll, 15000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [store]);
  const snapshot = store.snapshot;
  return (
    <section aria-label="Cardano balances" style={{ padding: "16px" }}>
      <h2>Balances</h2>
      {store.state === "idle" && (
        <p role="status">Select an available wallet to view balances.</p>
      )}
      {store.state === "loading" && <p role="status">Loading balances…</p>}
      {store.state === "error" && <p role="alert">{store.error}</p>}
      {store.state === "ready" && snapshot && (
        <React.Fragment>
          <p aria-label="ADA balance">
            {formatCardanoQuantity(snapshot.available, 6)} ADA
          </p>
          <h3>Native assets</h3>
          {snapshot.assets.length === 0 && <p>No native assets</p>}
          <ul>
            {store.tokenBalanceRegistry.balances.map(({ asset }) => (
              <li key={asset.assetId}>
                <span>
                  {asset.ticker ||
                    asset.name ||
                    asset.fingerprint ||
                    asset.assetId}
                </span>{" "}
                <span>
                  {asset.decimals === undefined
                    ? asset.quantity + " raw units"
                    : formatCardanoQuantity(asset.quantity, asset.decimals)}
                </span>
              </li>
            ))}
          </ul>
          {snapshot.metadataState === "partial" && (
            <p role="status">
              Some asset metadata is unavailable. Raw quantities are preserved.
            </p>
          )}
        </React.Fragment>
      )}
      <button
        type="button"
        disabled={store.state === "loading" || store.state === "idle"}
        onClick={() => void store.refresh()}
      >
        Refresh balances
      </button>
    </section>
  );
});
