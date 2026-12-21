import React, { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { useLocation, useNavigate, useParams } from "react-router";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { useStore } from "../../../stores";
import { formatCardanoQuantity } from "../../main/cardano-financial";
export function cardanoExplorerUrl(
  template: string | undefined,
  id: string
): string | undefined {
  if (!template || !/^[a-f0-9]{64}$/.test(id)) return undefined;
  try {
    const url = new URL(template.replace("{txHash}", id));
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export const CardanoActivityDetails = observer(() => {
  const { cardanoQueriesStore } = useStore();
  const store = cardanoQueriesStore.history;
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
  const navigate = useNavigate();
  const { txId } = useParams<{ txId: string }>();
  const location = useLocation();
  const captured = location.state as
    | {
        ownerKey?: string;
        chainId?: string;
        chainName?: string;
        explorerTxUrl?: string;
      }
    | undefined;
  const item =
    captured?.ownerKey && captured.ownerKey === store.captureKey
      ? store.snapshot?.items.find((i) => i.id === txId)
      : undefined;
  const explorer =
    item && item.status === "confirmed"
      ? cardanoExplorerUrl(captured?.explorerTxUrl, item.id)
      : undefined;
  return (
    <HeaderLayout
      alternativeTitle="Transaction details"
      showBottomMenu={false}
      onBackButton={() => navigate(-1)}
    >
      <section
        aria-label="Cardano transaction details"
        style={{ padding: "16px", overflowWrap: "anywhere" }}
      >
        {!item ? (
          <p role="status">
            Transaction details are no longer available for this wallet or
            network. Open the transaction from Activity.
          </p>
        ) : (
          <React.Fragment>
            <h2>{captured?.chainName} transaction</h2>
            <p>{item.id}</p>
            <p>Network: {captured?.chainId}</p>
            {item.slot !== undefined && <p>Slot: {item.slot}</p>}
            {item.fromAddresses?.map((address) => (
              <p key={"from:" + address}>From: {address}</p>
            ))}
            {item.toAddresses?.map((address) => (
              <p key={"to:" + address}>To: {address}</p>
            ))}
            <p>Status: {item.status}</p>
            <p>Direction: {item.direction}</p>
            <p>
              {item.amount === undefined
                ? "Amount unavailable"
                : formatCardanoQuantity(item.amount, 6) + " ADA"}
            </p>
            {item.fee !== undefined && (
              <p>Fee: {formatCardanoQuantity(item.fee, 6)} ADA</p>
            )}
            {item.timestamp !== undefined && (
              <p>{new Date(item.timestamp).toISOString()}</p>
            )}
            {item.isDegraded && (
              <p role="status">
                Some transaction inputs are unavailable. Amounts and transfers
                have not been inferred.
              </p>
            )}
            <ul>
              {item.assets?.map((a) => (
                <li key={a.assetId}>
                  {a.direction}{" "}
                  {a.displayName || a.ticker || a.fingerprint || a.assetId}:{" "}
                  {a.decimals === undefined
                    ? a.amount + " raw units"
                    : formatCardanoQuantity(a.amount, a.decimals)}
                </li>
              ))}
            </ul>
            {explorer && (
              <a href={explorer} target="_blank" rel="noopener noreferrer">
                View captured-network explorer
              </a>
            )}
          </React.Fragment>
        )}
      </section>
    </HeaderLayout>
  );
});
