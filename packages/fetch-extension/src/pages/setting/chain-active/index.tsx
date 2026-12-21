import React, { FunctionComponent, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { HeaderLayout } from "../../../layouts";
import { useIntl } from "react-intl";
import { useNavigate } from "react-router";
import { useStore } from "../../../stores";
import style from "../style.module.scss";
import { PageButton } from "../page-button";
import { Button } from "reactstrap";
import { walletSupportsCardano } from "@utils/wallet-picker-address-sync";

const ChainItem: FunctionComponent<{
  chainName: string;
  enabled: boolean;
  unavailable: boolean;
  onClick: () => void;
}> = ({ chainName, enabled, unavailable, onClick }) => {
  return (
    <PageButton
      title={chainName}
      subParagraph={
        unavailable
          ? "Cardano networks are unavailable for the selected wallet."
          : undefined
      }
      onClick={(event) => {
        event.preventDefault();
        if (!unavailable) onClick();
      }}
      icons={[
        <label
          key="toggle"
          className="custom-toggle"
          style={{ marginBottom: 0 }}
        >
          <input
            type="checkbox"
            checked={enabled}
            disabled={unavailable}
            readOnly
          />
          <span className="custom-toggle-slider rounded-circle" />
        </label>,
      ]}
    />
  );
};

export const ChainActivePage: FunctionComponent = observer(() => {
  const navigate = useNavigate();
  const intl = useIntl();

  const { chainStore, analyticsStore, keyRingStore } = useStore();
  const [toggleError, setToggleError] = useState<string>();
  const togglePending = useRef(false);
  const wallet = keyRingStore.selectedKeyInfo;
  const supportsCardano = wallet !== undefined && walletSupportsCardano(wallet);

  const toggle = async (chainId: string) => {
    if (togglePending.current) return;
    togglePending.current = true;
    setToggleError(undefined);
    try {
      await chainStore.toggleChainInfoInUI(chainId);
    } catch {
      setToggleError("Could not update the network. Please try again.");
    } finally {
      togglePending.current = false;
    }
  };

  return (
    <HeaderLayout
      showChainName={false}
      canChangeChainInfo={false}
      alternativeTitle={intl.formatMessage({
        id: "setting.chain-active.title",
      })}
      onBackButton={() => {
        navigate(-1);
        analyticsStore.logEvent("back_click", { pageName: "Show/Hide Chains" });
      }}
    >
      <Button
        text="Add New Evm Chain"
        color="primary"
        size="medium"
        style={{ width: "100%" }}
        onClick={() => {
          analyticsStore.logEvent("add_new_evm_chain_click");
          navigate("/setting/addEvmChain");
        }}
      >
        Add New Evm Chain
      </Button>
      <div className={style["container"]}>
        {toggleError && <p role="alert">{toggleError}</p>}
        {chainStore.chainInfos.map((chainInfo) => (
          <ChainItem
            key={chainInfo.chainId}
            chainName={chainInfo.chainName}
            enabled={chainStore.isEnabledChain(chainInfo.chainId)}
            unavailable={
              chainInfo.features?.includes("cardano") === true &&
              !supportsCardano
            }
            onClick={() => void toggle(chainInfo.chainId)}
          />
        ))}
      </div>
    </HeaderLayout>
  );
});
