import { resolveRegisteredChainFamily } from "@keplr-wallet/common";
import { ButtonV2 } from "@components-v2/buttons/button";
import { Card } from "@components-v2/card";
import { SearchBar } from "@components-v2/search-bar";
import { TabsPanel } from "@components-v2/tabs/tabsPanel-2";
import { useConfirm } from "@components/confirm";
import { messageAndGroupListenerUnsubscribe } from "@graphQL/messages-api";
import { formatAddress } from "@utils/format";
import { walletSupportsCardano } from "@utils/wallet-picker-address-sync";
import classnames from "classnames";
import { observer } from "mobx-react-lite";
import React, { FunctionComponent, useState } from "react";
import { useIntl } from "react-intl";
import { useNavigate } from "react-router";
import { useStore } from "../../stores";
import style from "./chain-list.module.scss";
import {
  getFilteredChainValues,
  isCosmosTabChain,
  isEvmTabChain,
} from "@utils/filters";
import { NotificationOption } from "@components-v2/notification-option";
import { NoResults } from "@components-v2/no-results";
import { useLoadingIndicator } from "@components/loading-indicator";
interface ChainListProps {
  showAddress?: boolean;
  setIsSelectNetOpen?: React.Dispatch<React.SetStateAction<boolean>>;
}
export const ChainList: FunctionComponent<ChainListProps> = observer(
  ({ showAddress, setIsSelectNetOpen }) => {
    const {
      chatStore,
      proposalStore,
      chainStore,
      analyticsStore,
      accountStore,
      keyRingStore,
      addressCacheSyncManager,
    } = useStore();
    const [cosmosSearchTerm, setCosmosSearchTerm] = useState("");
    const [evmSearchTerm, setEvmSearchTerm] = useState("");
    const [cardanoSearchTerm, setCardanoSearchTerm] = useState("");
    const [networkError, setNetworkError] = useState<string>();
    const addressForChain = (chainId: string) => {
      const family = resolveRegisteredChainFamily(
        chainId,
        chainStore.modularChainInfos
      );
      if (family?.family === "cardano") {
        if (chainId !== chainStore.selectedChainId) return "";
        const id = keyRingStore.selectedKeyInfo?.id;
        const row = id ? addressCacheSyncManager.rows[id] : undefined;
        return row?.state === "ready" ? row.address : "";
      }
      return accountStore.getAccount(chainId).bech32Address;
    };
    const chooseChain = async (chainId: string, chainName: string) => {
      const previous = chainStore.current;
      const previousId = chainStore.selectedChainId;
      setNetworkError(undefined);
      try {
        await chainStore.selectChain(chainId);
        chatStore.userDetailsStore.resetUser();
        proposalStore.resetProposals();
        chatStore.messagesStore.resetChatList();
        chatStore.messagesStore.setIsChatSubscriptionActive(false);
        messageAndGroupListenerUnsubscribe();
        if (chainId !== previousId)
          analyticsStore.logEvent("chain_change_click", {
            chainId: previousId,
            chainName:
              previous.chainId === previousId ? previous.chainName : previousId,
            toChainId: chainId,
            toChainName: chainName,
          });
        setIsSelectNetOpen?.(false);
      } catch {
        setNetworkError("Could not change network. Please try again.");
      }
    };

    const intl = useIntl();
    const navigate = useNavigate();
    const confirm = useConfirm();
    const loadingIndicator = useLoadingIndicator();
    const mainChainList = chainStore.chainInfos.filter(
      (chainInfo) =>
        !chainInfo.beta &&
        isCosmosTabChain(chainInfo) &&
        !chainInfo.features?.includes("cardano") &&
        chainStore.isEnabledChain(chainInfo.chainId)
    );

    const evmChainList = chainStore.chainInfos.filter(
      (chainInfo) =>
        isEvmTabChain(chainInfo) && chainStore.isEnabledChain(chainInfo.chainId)
    );

    const betaChainList = chainStore.chainInfosInListUI.filter(
      (chainInfo) => chainInfo.beta && !chainInfo.features?.includes("cardano")
    );

    const cosmosMainList = mainChainList.filter(
      (chainInfo) => !chainInfo.isTestnet
    );

    const evmMainList = evmChainList.filter(
      (chainInfo) => !chainInfo.isTestnet
    );

    const cosmosList = chainStore.showTestnet ? mainChainList : cosmosMainList;
    const evmList = chainStore.showTestnet ? evmChainList : evmMainList;

    const selectedWallet = keyRingStore.selectedKeyInfo;
    const isCardanoSupportedWallet =
      selectedWallet !== undefined && walletSupportsCardano(selectedWallet);

    const cardanoChainList = chainStore.chainInfos.filter(
      (chainInfo) =>
        chainInfo.features?.includes("cardano") &&
        chainStore.isEnabledChain(chainInfo.chainId)
    );

    const cardanoMainList = cardanoChainList.filter(
      (chainInfo) => !chainInfo.isTestnet
    );

    const cardanoList = chainStore.showTestnet
      ? cardanoChainList
      : cardanoMainList;

    const selectedChainId = chainStore.selectedChainId;
    const selectedMark = (
      <img
        src={require("@assets/svg/wireframe/check.svg")}
        alt="Selected network"
      />
    );

    const tabs = [
      {
        id: "Cosmos",
        component: (
          <div>
            <NotificationOption
              name="Show Testnet"
              isChecked={chainStore.showTestnet}
              handleOnChange={() =>
                chainStore.toggleShowTestnet(!chainStore.showTestnet)
              }
              cardStyles={{
                background: "transparent",
                padding: "0px",
                marginBottom: "24px",
              }}
            />

            <SearchBar
              onSearchTermChange={setCosmosSearchTerm}
              searchTerm={cosmosSearchTerm}
              valuesArray={cosmosList}
              itemsStyleProp={{ height: "100%" }}
              filterFunction={getFilteredChainValues}
              emptyContent={<NoResults styles={{ height: "200px" }} />}
              midElement={
                <ButtonV2
                  styleProps={{
                    height: "48px",
                    marginTop: "0px",
                    fontSize: "14px",
                  }}
                  onClick={(e: any) => {
                    e.preventDefault();
                    analyticsStore.logEvent("manage_networks_click", {
                      pageName: "Home",
                    });
                    navigate("/manage-networks");
                  }}
                  text={"Manage Networks"}
                />
              }
              renderResult={(chainInfo, index) => (
                <Card
                  key={index}
                  leftImage={
                    chainInfo.embedded.chainSymbolImageUrl !== undefined
                      ? chainInfo.embedded.chainSymbolImageUrl
                      : chainInfo.chainName
                      ? chainInfo.chainName[0].toUpperCase()
                      : ""
                  }
                  leftImageStyle={{
                    backgroundColor: !chainInfo.embedded.chainSymbolImageUrl
                      ? "#dddfdf"
                      : "transparent",
                  }}
                  heading={chainInfo.chainName}
                  isActive={chainInfo.chainId === selectedChainId}
                  rightContent={
                    chainInfo.chainId === selectedChainId ? selectedMark : ""
                  }
                  onClick={() =>
                    void chooseChain(chainInfo.chainId, chainInfo.chainName)
                  }
                  subheading={
                    showAddress
                      ? formatAddress(addressForChain(chainInfo.chainId))
                      : null
                  }
                />
              )}
            />
            {cosmosSearchTerm === "" && (
              <React.Fragment>
                {betaChainList.length > 0 && (
                  <div className={style["chain-title"]}>Beta support</div>
                )}

                {betaChainList.map((chainInfo) => (
                  <Card
                    key={chainInfo.chainId}
                    leftImage={
                      chainInfo.embedded.chainSymbolImageUrl !== undefined
                        ? chainInfo.embedded.chainSymbolImageUrl
                        : chainInfo.chainName
                        ? chainInfo.chainName[0].toUpperCase()
                        : ""
                    }
                    leftImageStyle={{
                      backgroundColor: !chainInfo.embedded.chainSymbolImageUrl
                        ? "#dddfdf"
                        : "transparent",
                    }}
                    heading={chainInfo.chainName}
                    isActive={chainInfo.chainId === selectedChainId}
                    rightContent={
                      chainInfo.chainId === selectedChainId
                        ? selectedMark
                        : require("@assets/svg/wireframe/closeImage.svg")
                    }
                    rightContentStyle={{ height: "24px", width: "24px" }}
                    rightContentOnClick={async (e: any) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (chainInfo.chainId === chainStore.selectedChainId)
                        return;
                      setNetworkError(undefined);

                      if (
                        await confirm.confirm({
                          paragraph: intl.formatMessage(
                            {
                              id: "chain.remove.confirm.paragraph",
                            },
                            {
                              chainName: chainInfo.chainName,
                            }
                          ),
                        })
                      ) {
                        loadingIndicator.setIsLoading("remove-chain", true);
                        try {
                          await chainStore.removeChainInfo(chainInfo.chainId);
                        } catch {
                          setNetworkError(
                            "Could not remove the network. Please try again."
                          );
                        } finally {
                          loadingIndicator.setIsLoading("remove-chain", false);
                        }
                      }
                    }}
                    onClick={() =>
                      void chooseChain(chainInfo.chainId, chainInfo.chainName)
                    }
                    subheading={
                      showAddress
                        ? formatAddress(addressForChain(chainInfo.chainId))
                        : null
                    }
                  />
                ))}
              </React.Fragment>
            )}

            <a
              href="https://chains.keplr.app/"
              target="_blank"
              rel="noopener noreferrer"
              style={{ display: "none" }}
            >
              <div
                className={classnames(style["chainName"], style["addChain"])}
              >
                <div>
                  {intl.formatMessage({ id: "main.suggest.chain.link" })}
                </div>
              </div>
            </a>
          </div>
        ),
      },
      {
        id: "EVM",
        component: (
          <div>
            <NotificationOption
              name="Show Testnet"
              isChecked={chainStore.showTestnet}
              handleOnChange={() =>
                chainStore.toggleShowTestnet(!chainStore.showTestnet)
              }
              cardStyles={{
                background: "transparent",
                padding: "0px",
                marginBottom: "24px",
              }}
            />
            <SearchBar
              searchTerm={evmSearchTerm}
              onSearchTermChange={setEvmSearchTerm}
              valuesArray={evmList}
              itemsStyleProp={{ height: "100%" }}
              filterFunction={getFilteredChainValues}
              emptyContent={<NoResults styles={{ height: "200px" }} />}
              midElement={
                <ButtonV2
                  styleProps={{
                    height: "48px",
                    marginTop: "0px",
                    fontSize: "14px",
                  }}
                  onClick={(e: any) => {
                    e.preventDefault();
                    analyticsStore.logEvent("manage_networks_click", {
                      pageName: "Home",
                    });
                    navigate("/manage-networks");
                  }}
                  text={"Manage Networks"}
                />
              }
              renderResult={(chainInfo, index) => (
                <Card
                  key={index}
                  leftImage={
                    chainInfo.embedded.chainSymbolImageUrl !== undefined
                      ? chainInfo.embedded.chainSymbolImageUrl
                      : chainInfo.chainName
                      ? chainInfo.chainName[0].toUpperCase()
                      : ""
                  }
                  leftImageStyle={{
                    backgroundColor: !chainInfo.embedded.chainSymbolImageUrl
                      ? "#dddfdf"
                      : "transparent",
                  }}
                  heading={chainInfo.chainName}
                  isActive={chainInfo.chainId === selectedChainId}
                  rightContent={
                    chainInfo.chainId === selectedChainId ? selectedMark : ""
                  }
                  onClick={() =>
                    void chooseChain(chainInfo.chainId, chainInfo.chainName)
                  }
                  subheading={
                    showAddress
                      ? formatAddress(addressForChain(chainInfo.chainId))
                      : null
                  }
                />
              )}
            />
          </div>
        ),
      },
      {
        id: "Cardano",
        component: (
          <div>
            {isCardanoSupportedWallet ? (
              <React.Fragment>
                <NotificationOption
                  name="Show testnet"
                  isChecked={chainStore.showTestnet}
                  handleOnChange={() =>
                    chainStore.toggleShowTestnet(!chainStore.showTestnet)
                  }
                  cardStyles={{
                    background: "transparent",
                    padding: "0px",
                    marginBottom: "24px",
                  }}
                />
                <SearchBar
                  searchTerm={cardanoSearchTerm}
                  onSearchTermChange={setCardanoSearchTerm}
                  valuesArray={cardanoList}
                  itemsStyleProp={{ height: "100%" }}
                  filterFunction={getFilteredChainValues}
                  emptyContent={<NoResults styles={{ height: "200px" }} />}
                  midElement={
                    <ButtonV2
                      styleProps={{
                        height: "48px",
                        marginTop: "0px",
                        fontSize: "14px",
                      }}
                      onClick={(e: any) => {
                        e.preventDefault();
                        analyticsStore.logEvent("manage_networks_click", {
                          pageName: "Home",
                        });
                        navigate("/manage-networks");
                      }}
                      text={"Manage networks"}
                    />
                  }
                  renderResult={(chainInfo, index) => (
                    <Card
                      key={index}
                      leftImage={
                        chainInfo.embedded.chainSymbolImageUrl !== undefined
                          ? chainInfo.embedded.chainSymbolImageUrl
                          : chainInfo.chainName
                          ? chainInfo.chainName[0].toUpperCase()
                          : ""
                      }
                      leftImageStyle={{
                        backgroundColor: !chainInfo.embedded.chainSymbolImageUrl
                          ? "#dddfdf"
                          : "transparent",
                      }}
                      heading={chainInfo.chainName}
                      isActive={chainInfo.chainId === selectedChainId}
                      rightContent={
                        chainInfo.chainId === selectedChainId
                          ? selectedMark
                          : ""
                      }
                      onClick={() =>
                        void chooseChain(chainInfo.chainId, chainInfo.chainName)
                      }
                      subheading={
                        showAddress
                          ? formatAddress(addressForChain(chainInfo.chainId))
                          : null
                      }
                    />
                  )}
                />
              </React.Fragment>
            ) : (
              <div className={style["unsupported-message"]}>
                <div className={style["message-text"]}>
                  Cardano networks are unavailable for the selected wallet
                </div>
                <div className={style["message-subtitle"]}>
                  Select a wallet that supports Cardano networks
                </div>
              </div>
            )}
          </div>
        ),
      },
    ];
    return (
      <div className={style["chainListContainer"]}>
        {networkError && <p role="alert">{networkError}</p>}
        <TabsPanel
          tabs={tabs}
          onTabChange={(tabId: string) => {
            analyticsStore.logEvent(`${tabId.toLowerCase()}_tab_click`, {
              pageName: "Home",
            });
          }}
        />
      </div>
    );
  }
);
