import React, { FunctionComponent } from "react";
import { useNavigate } from "react-router";
import { observer } from "mobx-react-lite";
import { useStore } from "../../stores";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { getNativeBridgeModeByChainId } from "../../utils/native-bridge-mode";
import { BridgeSupportedContent } from "./bridge-supported-content";
import { BridgeUnsupportedState } from "./bridge-unsupported-state";

export const BridgePage: FunctionComponent = observer(() => {
  const { chainStore } = useStore();
  const navigate = useNavigate();
  const chainId = chainStore.current.chainId;
  const mode = getNativeBridgeModeByChainId(chainId);

  return (
    <HeaderLayout
      showTopMenu={true}
      smallTitle={true}
      showChainName={false}
      showBottomMenu={false}
      alternativeTitle={"Bridge"}
      canChangeChainInfo={false}
      onBackButton={() => navigate("/")}
    >
      {mode === "none" ? (
        <BridgeUnsupportedState />
      ) : (
        <BridgeSupportedContent chainId={chainId} mode={mode} />
      )}
    </HeaderLayout>
  );
});
