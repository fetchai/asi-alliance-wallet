import React, { FunctionComponent } from "react";

import { observer } from "mobx-react-lite";
import { useStore } from "../../stores";

import { useLoadingIndicator } from "@components/loading-indicator";
import { messageAndGroupListenerUnsubscribe } from "@graphQL/messages-api";
import { Card } from "@components-v2/card";
import { useIntl } from "react-intl";
import { useNavigate } from "react-router";
import { formatAddress } from "@utils/format";
import style from "./style.module.scss";
import { getKeyInfoSocial, isPrivateKeyType } from "@utils/index";
import { Skeleton } from "@components-v2/skeleton-loader";
import { resolveWalletPickerItemState } from "../../utils/resolve-wallet-picker-item-state";
import { hasKnownUnsupportedCardanoWallet } from "../../utils/cardano-chain-repair";
import { ensureCompatibleChainForUpcomingWallet } from "../../utils/ensure-compatible-chain-for-upcoming-wallet";
import { useWalletPickerAddressSync } from "./use-wallet-picker-address-sync";

interface SetKeyRingProps {
  navigateTo?: any;
  onItemSelect?: () => void;
  setIsOptionsOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedWalletId?: React.Dispatch<React.SetStateAction<string>>;
  setIsSelectWalletOpen?: React.Dispatch<React.SetStateAction<boolean>>;
}

export const SetKeyRingPage: FunctionComponent<SetKeyRingProps> = observer(
  ({
    navigateTo,
    onItemSelect,
    setIsOptionsOpen,
    setIsSelectWalletOpen,
    setSelectedWalletId,
  }) => {
    const intl = useIntl();
    const navigate = useNavigate();
    const {
      chainStore,
      addressCacheSyncManager,
      keyRingStore,
      analyticsStore,
      chatStore,
      proposalStore,
    } = useStore();

    const chainId = chainStore.current.chainId;
    const loadingIndicator = useLoadingIndicator();

    const { rowsById, canRetry, retry } = useWalletPickerAddressSync(
      addressCacheSyncManager
    );

    const getOptionIcon = (keyStore: any) => {
      if (keyStore.type === "ledger") {
        return require("@assets/svg/wireframe/ledger-indicator.svg");
      }

      if (isPrivateKeyType(keyStore.type)) {
        const { email, socialType } = getKeyInfoSocial(keyStore);
        if (email && socialType === "apple") {
          return require("@assets/svg/wireframe/apple-logo.svg");
        }
        if (email && socialType === "google") {
          return require("@assets/svg/wireframe/google-logo.svg");
        }
      }
      return;
    };

    return (
      <div>
        {canRetry &&
          Object.values(rowsById).some(
            (row) => row.state === "error" || row.state === "stale"
          ) && (
            <button type="button" onClick={() => void retry()}>
              Retry addresses
            </button>
          )}
        {keyRingStore.keyInfos.map((keyStore) => {
          const keyRingMeta = keyStore.insensitive["keyRingMeta"] as any;

          const nameByChain = keyRingMeta?.nameByChain
            ? JSON.parse(keyRingMeta?.nameByChain)
            : {};

          const accountName =
            nameByChain?.[chainId] ||
            keyStore.name ||
            intl.formatMessage({
              id: "setting.keyring.unnamed-account",
            });

          return (
            <Card
              key={keyStore.id}
              heading={
                <React.Fragment>
                  {accountName}
                  {getOptionIcon(keyStore) && (
                    <span className={style["rightIconContainer"]}>
                      <img
                        src={getOptionIcon(keyStore)}
                        alt="Right Section"
                        className={style["rightIcon"]}
                      />
                    </span>
                  )}
                </React.Fragment>
              }
              rightContent={
                <div style={{ display: "flex", columnGap: "12px" }}>
                  {keyStore.isSelected ? (
                    <img
                      style={{
                        width: "16px",
                        height: "16px",
                      }}
                      src={require("@assets/svg/wireframe/check.svg")}
                      alt=""
                    />
                  ) : (
                    ""
                  )}
                  <img
                    style={{
                      width: "16px",
                      height: "16px",
                      cursor: "pointer",
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsSelectWalletOpen?.(false);
                      setIsOptionsOpen?.(true);
                      setSelectedWalletId?.(keyStore.id);
                    }}
                    src={require("@assets/svg/edit-icon.svg")}
                    alt=""
                  />
                </div>
              }
              subheading={
                resolveWalletPickerItemState(rowsById[keyStore.id]).loading ? (
                  <Skeleton height="14px" width="100px" />
                ) : rowsById[keyStore.id]?.state === "ready" ? (
                  formatAddress(rowsById[keyStore.id].address)
                ) : (
                  <span role="status">
                    {resolveWalletPickerItemState(rowsById[keyStore.id]).text}
                  </span>
                )
              }
              style={{
                padding: "18px 18px",
              }}
              isActive={keyStore.isSelected}
              onClick={
                keyStore.isSelected ||
                (!resolveWalletPickerItemState(rowsById[keyStore.id])
                  .clickable &&
                  !(
                    chainStore.current.features?.includes("cardano") &&
                    hasKnownUnsupportedCardanoWallet(keyStore)
                  ))
                  ? undefined
                  : async (e: any) => {
                      e.preventDefault();
                      loadingIndicator.setIsLoading("keyring", true);
                      try {
                        const projection =
                          await ensureCompatibleChainForUpcomingWallet({
                            selectWallet: async () => {
                              await keyRingStore.selectKeyRing(keyStore.id);
                            },
                            refreshWallet: async () => {
                              await keyRingStore.refreshKeyRingStatus();
                            },
                            refreshNetwork: () =>
                              chainStore.syncNetworkProjection(),
                          });
                        if (projection !== "applied") {
                          loadingIndicator.setIsLoading("keyring", false);
                          return;
                        }
                        analyticsStore.logEvent("change_wallet_click");
                        loadingIndicator.setIsLoading("keyring", false);
                        chatStore.userDetailsStore.resetUser();
                        proposalStore.resetProposals();
                        chatStore.messagesStore.resetChatList();
                        chatStore.messagesStore.setIsChatSubscriptionActive(
                          false
                        );
                        messageAndGroupListenerUnsubscribe();
                        navigate(navigateTo);
                        onItemSelect?.();
                      } catch (e: any) {
                        console.log(`Failed to change keyring: ${e.message}`);
                        loadingIndicator.setIsLoading("keyring", false);
                      }
                    }
              }
            />
          );
        })}
      </div>
    );
  }
);
