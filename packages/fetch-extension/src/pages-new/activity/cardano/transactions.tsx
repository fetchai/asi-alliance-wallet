import React, { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { useNavigate } from "react-router";
import { HeaderLayout } from "@layouts-v2/header-layout";
import type { CardanoHistoryStore } from "@keplr-wallet/stores";
import type { CardanoTxHistoryItem } from "@keplr-wallet/background";
import { useStore } from "../../../stores";
import { formatCardanoQuantity } from "../../main/cardano-financial";
import { getStateErrorMessage, isTransientState } from "./state-helpers";

export const CardanoTransactionsView = observer(
  ({
    store,
    onOpen,
  }: {
    store: CardanoHistoryStore;
    onOpen: (item: CardanoTxHistoryItem) => void;
  }) => {
    const contextKey = store.contextKey;
    useEffect(() => {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const refresh = async () => {
        await store.refresh(false, document.visibilityState !== "hidden");
        if (!stopped) timer = setTimeout(refresh, 15000);
      };
      const resume = () => {
        if (document.visibilityState !== "hidden") void store.refresh();
      };
      void refresh();
      document.addEventListener("visibilitychange", resume);
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        document.removeEventListener("visibilitychange", resume);
      };
    }, [store, contextKey]);
    const snapshot = store.snapshot;
    const transient = snapshot && isTransientState(snapshot.state);
    const unavailable = snapshot && !snapshot.isSettled && !transient;
    return (
      <section
        aria-label="Cardano transaction history"
        style={{ padding: "16px" }}
      >
        <h2>Transactions</h2>
        {store.loading && !snapshot && (
          <p role="status">Loading transaction history…</p>
        )}
        {transient && <p role="status">Wallet is syncing. Please wait...</p>}
        {store.error && <p role="alert">{store.error}</p>}
        {unavailable && (
          <p role="alert">
            {getStateErrorMessage(snapshot.state, snapshot.error)}
          </p>
        )}
        {snapshot?.state === "empty_valid" &&
          snapshot.isSettled &&
          snapshot.items.length === 0 && <p>No transactions yet</p>}
        <ul>
          {snapshot?.items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onOpen(item)}>
                {item.direction === "unknown" ? "Transaction" : item.direction}{" "}
                ·{" "}
                {item.amount === undefined
                  ? "Amount unavailable"
                  : formatCardanoQuantity(item.amount, 6) + " ADA"}{" "}
                · {item.status}
                {item.assets?.map((asset) => (
                  <span key={asset.assetId}>
                    {" · "}
                    {asset.displayName ||
                      asset.ticker ||
                      asset.fingerprint ||
                      asset.assetId}{" "}
                    {asset.decimals === undefined
                      ? asset.amount + " raw units"
                      : formatCardanoQuantity(asset.amount, asset.decimals)}
                  </span>
                ))}
                {item.isDegraded && " · Some details unavailable"}
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          disabled={store.loading || !contextKey}
          onClick={() => void store.refresh()}
        >
          Retry history
        </button>
        {snapshot?.mightHaveMore && (
          <button
            type="button"
            disabled={store.loading}
            onClick={() => void store.refresh(true)}
          >
            Load more transactions
          </button>
        )}
      </section>
    );
  }
);
export const CardanoTransactionsTab = observer(() => {
  const { cardanoQueriesStore, chainStore } = useStore();
  const navigate = useNavigate();
  const store = cardanoQueriesStore.history;
  return (
    <CardanoTransactionsView
      store={store}
      onOpen={(item) =>
        navigate("/activity/cardano/" + item.id, {
          state: {
            ownerKey: store.captureKey,
            chainId: chainStore.current.chainId,
            chainName: chainStore.current.chainName,
            explorerTxUrl: (
              chainStore.current.embedded as {
                txExplorer?: { txUrl?: string };
              }
            ).txExplorer?.txUrl,
          },
        })
      }
    />
  );
});
export const CardanoActivityPage = () => {
  const navigate = useNavigate();
  return (
    <HeaderLayout
      alternativeTitle="Cardano activity"
      showBottomMenu={false}
      onBackButton={() => navigate(-1)}
    >
      <CardanoTransactionsTab />
    </HeaderLayout>
  );
};
