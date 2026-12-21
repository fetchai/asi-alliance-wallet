import { Card } from "@components-v2/card";
import { SearchBar } from "@components-v2/search-bar";
import { TabsPanel } from "@components-v2/tabs/tabsPanel-2";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { observer } from "mobx-react-lite";
import React, { FunctionComponent, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { useNavigate } from "react-router";
import { useStore } from "../../../stores";
import style from "./style.module.scss";
import { ToggleSwitchButton } from "@components-v2/buttons/toggle-switch-button";
import { ButtonV2 } from "@components-v2/buttons/button";
import {
  getFilteredChainValues,
  isCosmosTabChain,
  isEvmTabChain,
} from "@utils/filters";
import { walletSupportsCardano } from "@utils/wallet-picker-address-sync";
import { NoResults } from "@components-v2/no-results";

export const ManageNetworks: FunctionComponent = observer(() => {
  const intl = useIntl();
  const navigate = useNavigate();

  const { chainStore, analyticsStore, keyRingStore } = useStore();

  const [cosmosSearchTerm, setCosmosSearchTerm] = useState("");
  const [evmSearchTerm, setEvmSearchTerm] = useState("");
  const [cardanoSearchTerm, setCardanoSearchTerm] = useState("");
  const [selectedTab, setSelectedTab] = useState("Cosmos");
  const [toggleError, setToggleError] = useState<string>();
  const togglePending = useRef(false);

  const mainChainList = chainStore.chainInfos.filter(
    (chainInfo) =>
      isCosmosTabChain(chainInfo) && !chainInfo.features?.includes("cardano")
  );

  const evmChainList = chainStore.chainInfos.filter((chainInfo) =>
    isEvmTabChain(chainInfo)
  );

  const wallet = keyRingStore.selectedKeyInfo;
  const isCardanoSupported =
    wallet !== undefined && walletSupportsCardano(wallet);
  const cardanoChainList = chainStore.chainInfos.filter((chainInfo) =>
    chainInfo.features?.includes("cardano")
  );

  const isChainEnabled = (chainId: string) => {
    return (
      chainStore.isEnabledChain(chainId) && chainStore.hasModularChain(chainId)
    );
  };

  const onToggleChain = async (chainId: string, cardano = false) => {
    if (togglePending.current) return;
    togglePending.current = true;
    setToggleError(undefined);
    try {
      if (cardano) {
        await chainStore.toggleChainInfoInUI(chainId);
      } else {
        if (isChainEnabled(chainId)) {
          await chainStore.disableChainInfoInUI(chainId);
        } else {
          await chainStore.enableChainInfoInUI(chainId);
        }
        await chainStore.updateChainInfosFromBackground();
        await chainStore.updateEnabledChainIdentifiersFromBackground();
      }
    } catch {
      setToggleError("Could not update the network. Please try again.");
    } finally {
      togglePending.current = false;
    }
  };

  const tabs = [
    {
      id: "Cosmos",
      component: (
        <div>
          <SearchBar
            onSearchTermChange={setCosmosSearchTerm}
            searchTerm={cosmosSearchTerm}
            valuesArray={mainChainList}
            filterFunction={getFilteredChainValues}
            midElement={
              <ButtonV2
                styleProps={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  height: "48px",
                  fontSize: "14px",
                  fontWeight: 400,
                }}
                onClick={(e: any) => {
                  e.preventDefault();
                  navigate("/setting/addCosmosChain");
                }}
                gradientText={""}
                text="Add Custom Cosmos Network"
              />
            }
            emptyContent={<NoResults styles={{ height: "200px" }} />}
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
                rightContent={
                  <ToggleSwitchButton
                    checked={chainStore.isEnabledChain(chainInfo.chainId)}
                    onChange={async () => {
                      await onToggleChain(chainInfo.chainId);
                    }}
                  />
                }
              />
            )}
          />
        </div>
      ),
    },
    {
      id: "EVM",
      component: (
        <div>
          <SearchBar
            searchTerm={evmSearchTerm}
            onSearchTermChange={setEvmSearchTerm}
            valuesArray={evmChainList}
            filterFunction={getFilteredChainValues}
            midElement={
              <ButtonV2
                styleProps={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  height: "48px",
                  fontSize: "14px",
                  fontWeight: 400,
                }}
                onClick={(e: any) => {
                  e.preventDefault();
                  navigate("/setting/addEvmChain");
                }}
                gradientText={""}
                text={"Add Custom EVM Network"}
              />
            }
            emptyContent={<NoResults styles={{ height: "200px" }} />}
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
                rightContent={
                  <ToggleSwitchButton
                    checked={chainStore.isEnabledChain(chainInfo.chainId)}
                    onChange={async () => {
                      await onToggleChain(chainInfo.chainId);
                    }}
                  />
                }
              />
            )}
          />
        </div>
      ),
    },
    {
      id: "Cardano",
      component: isCardanoSupported ? (
        <div>
          <SearchBar
            searchTerm={cardanoSearchTerm}
            onSearchTermChange={setCardanoSearchTerm}
            valuesArray={cardanoChainList}
            filterFunction={getFilteredChainValues}
            emptyContent={<NoResults styles={{ height: "200px" }} />}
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
                rightContent={
                  <ToggleSwitchButton
                    checked={chainStore.isEnabledChain(chainInfo.chainId)}
                    onChange={async () => {
                      await onToggleChain(chainInfo.chainId, true);
                    }}
                  />
                }
              />
            )}
          />
        </div>
      ) : (
        <p>Cardano networks are unavailable for the selected wallet.</p>
      ),
    },
  ];

  return (
    <HeaderLayout
      smallTitle={true}
      showTopMenu={true}
      showChainName={false}
      showBottomMenu={false}
      canChangeChainInfo={false}
      alternativeTitle={intl.formatMessage({
        id:
          selectedTab === "EVM"
            ? "chain.manage-networks.evm"
            : selectedTab === "Cardano"
            ? "chain.manage-networks.cardano"
            : "chain.manage-networks.cosmos",
      })}
      onBackButton={() => {
        navigate("/");
      }}
    >
      <div className={style["chainListContainer"]}>
        {toggleError && <p role="alert">{toggleError}</p>}
        <TabsPanel
          onTabChange={(tabId: string) => {
            setSelectedTab(tabId);
            analyticsStore.logEvent(`${tabId.toLowerCase()}_tab_click`, {
              pageName: "Home",
            });
          }}
          tabs={tabs}
        />
      </div>
    </HeaderLayout>
  );
});
