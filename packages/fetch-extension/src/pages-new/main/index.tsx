import { resolveRegisteredChainFamily } from "@keplr-wallet/common";
import { CardanoIdentity } from "./cardano-identity";
import { CardanoBlockfrostRateLimitBanner } from "../../components-v2/cardano/blockfrost-rate-limit-banner";
import { useCardanoBlockfrostLimit } from "./use-cardano-blockfrost-limit";
import React, { FunctionComponent, useEffect, useRef, useState } from "react";

import { HeaderLayout } from "@layouts-v2/header-layout";

import { ButtonV2 } from "@components-v2/buttons/button";
import { Dropdown } from "@components-v2/dropdown";
import { useConfirm } from "@components/confirm";
import { getWalletConfig } from "@graphQL/config-api";
import { ChainList } from "@layouts-v2/header/chain-list";
import { getJWT } from "@utils/auth";
import { observer } from "mobx-react-lite";
import { useIntl } from "react-intl";
import { LineGraphView } from "../../components-v2/line-graph";
import { AUTH_SERVER } from "../../config.ui.var";
import { useStore } from "../../stores";
import { SetKeyRingPage } from "../keyring-dev";
import { LedgerAppModal } from "./ledger-app-modal";
import { WalletDetailsView } from "./wallet-details";
import { WalletOptions } from "./wallet-options";
import { useLanguage } from "../../languages";
import { useLoadingIndicator } from "@components/loading-indicator";

export const MainPage: FunctionComponent = observer(() => {
  const { chainStore } = useStore();
  const family = resolveRegisteredChainFamily(
    chainStore.current.chainId,
    chainStore.modularChainInfos
  );
  return family?.family === "cardano" ? (
    <CardanoIdentity />
  ) : (
    <CosmosMainPage />
  );
});

const CosmosMainPage: FunctionComponent = observer(() => {
  const [isSelectNetOpen, setIsSelectNetOpen] = useState(false);
  const [isSelectWalletOpen, setIsSelectWalletOpen] = useState(false);
  const [isOptionsOpen, setIsOptionsOpen] = useState<boolean>(false);
  const [selectedWalletId, setSelectedWalletId] = useState<string>("");
  const [tokenState, setTokenState] = useState({});
  const intl = useIntl();
  const language = useLanguage();
  const loadingIndicator = useLoadingIndicator();
  const fiatCurrency = language.fiatCurrency;
  const {
    chainStore,
    accountStore,
    keyRingStore,
    analyticsStore,
    chatStore,
    priceStore,
  } = useStore();

  const userState = chatStore.userDetailsStore;
  useEffect(() => {
    analyticsStore.logEvent("home_tab_click");
    analyticsStore.setUserProperties({
      totalAccounts: keyRingStore.keyInfos.length,
    });
  }, [analyticsStore, keyRingStore.keyInfos.length]);

  const confirm = useConfirm();

  const current = chainStore.current;
  const currentChainId = current.chainId;
  const blockfrostLimit = useCardanoBlockfrostLimit(
    currentChainId,
    !!current.features?.includes("cardano") &&
      keyRingStore.status === "unlocked"
  );

  const prevChainId = useRef<string | undefined>();
  useEffect(() => {
    if (!chainStore.isInitializing && prevChainId.current !== currentChainId) {
      (async () => {
        try {
          await chainStore.tryUpdateChain(chainStore.current.chainId);
        } catch (e) {
          console.log(e);
        }
      })();

      prevChainId.current = currentChainId;
    }
  }, [chainStore, confirm, chainStore.isInitializing, currentChainId, intl]);

  const accountInfo = accountStore.getAccount(chainStore.current.chainId);

  const currentCoinGeckoId =
    chainStore.current.feeCurrencies?.[0]?.coinGeckoId ??
    chainStore.current.stakeCurrency?.coinGeckoId ??
    chainStore.current.currencies?.[0]?.coinGeckoId;

  const priceInVsCurrency = currentCoinGeckoId
    ? priceStore.getPrice(currentCoinGeckoId, fiatCurrency)
    : undefined;

  /// Fetching wallet config info
  useEffect(() => {
    if (keyRingStore.selectedKeyInfo?.type === "ledger") {
      return;
    }
    getJWT(chainStore.current.chainId, AUTH_SERVER).then((res) => {
      chatStore.userDetailsStore.setAccessToken(res);
      getWalletConfig(userState.accessToken)
        .then((config) => chatStore.userDetailsStore.setWalletConfig(config))
        .catch((error) => {
          console.log(error);
        });
    });
  }, [
    chainStore,
    chainStore.current.chainId,
    accountInfo.bech32Address,
    keyRingStore.selectedKeyInfo?.type,
  ]);

  // hides the loader after current chain is switched
  // to the added custom chain from /suggest page
  useEffect(() => {
    if (chainStore.selectedChainId === chainStore.current.chainId) {
      loadingIndicator.setIsLoading("chain-suggest-switch", false);
    }
  }, [chainStore.selectedChainId, chainStore.current]);

  return (
    <HeaderLayout
      innerStyle={{
        marginBottom: "0px",
      }}
    >
      <CardanoBlockfrostRateLimitBanner presentation={blockfrostLimit} />
      <LedgerAppModal />
      <WalletDetailsView
        setIsSelectNetOpen={setIsSelectNetOpen}
        setIsSelectWalletOpen={setIsSelectWalletOpen}
        tokenState={tokenState}
      />
      <LineGraphView
        setTokenState={setTokenState}
        tokenName={
          chainStore.current.feeCurrencies?.[0]?.coinGeckoId ??
          chainStore.current.stakeCurrency?.coinGeckoId ??
          chainStore.current.currencies?.[0]?.coinGeckoId
        }
        tokenDenom={
          chainStore.current.feeCurrencies?.[0]?.coinDenom ??
          chainStore.current.stakeCurrency?.coinDenom ??
          chainStore.current.currencies?.[0]?.coinDenom
        }
        tokenState={tokenState}
        priceInVsCurrency={priceInVsCurrency}
        vsCurrencySymbol={
          priceStore.supportedVsCurrencies[fiatCurrency]?.symbol || ""
        }
      />

      <Dropdown
        styleProp={{ height: "595px", maxHeight: "595px" }}
        setIsOpen={setIsSelectNetOpen}
        isOpen={isSelectNetOpen}
        title="Change Network"
        closeClicked={() => setIsSelectNetOpen(false)}
      >
        <ChainList setIsSelectNetOpen={setIsSelectNetOpen} />
      </Dropdown>
      <Dropdown
        isOpen={isSelectWalletOpen}
        setIsOpen={setIsSelectWalletOpen}
        title="Change Wallet"
        closeClicked={() => {
          setIsSelectWalletOpen(false);
          analyticsStore.logEvent("change_wallet_click", {
            pageName: "Home",
          });
        }}
      >
        <SetKeyRingPage
          onItemSelect={() => setIsSelectWalletOpen(false)}
          setSelectedWalletId={setSelectedWalletId}
          setIsSelectWalletOpen={setIsSelectWalletOpen}
          setIsOptionsOpen={setIsOptionsOpen}
        />
        <ButtonV2
          text="Add New Wallet"
          styleProps={{
            height: "56px",
            background: "white",
            fontSize: "14px",
            paddingBottom: "14px",
            paddingTop: "14px",
          }}
          onClick={(e: any) => {
            e.preventDefault();
            analyticsStore.logEvent("add_new_wallet_click", {
              pageName: "Home",
            });
            setIsSelectWalletOpen(false);
            browser.tabs.create({
              url: "/popup.html#/register",
            });
          }}
        />
      </Dropdown>
      <Dropdown
        setIsOpen={setIsOptionsOpen}
        isOpen={isOptionsOpen}
        title={"Manage Wallet"}
        closeClicked={() => setIsOptionsOpen(false)}
      >
        <WalletOptions selectedWalletId={selectedWalletId} />
      </Dropdown>
    </HeaderLayout>
  );
});
