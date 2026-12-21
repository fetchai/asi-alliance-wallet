import { observer } from "mobx-react-lite";
import { useStore } from "../../stores";
import { HeaderLayout } from "@layouts-v2/header-layout";
import React from "react";
import { useNavigate } from "react-router";
import style from "./style.module.scss";
import { Dashboard } from "./dashboard";

export const Stake = observer(() => {
  const { chainStore } = useStore();
  const navigate = useNavigate();

  return (
    <HeaderLayout
      showBottomMenu={true}
      showTopMenu={false}
      onBackButton={() => navigate("/")}
    >
      {chainStore.current.features?.includes("cardano") ? (
        <p role="status">Staking is unavailable on this network.</p>
      ) : (
        <React.Fragment>
          <div className={style["title"]}>Stake</div>
          <Dashboard />
        </React.Fragment>
      )}
    </HeaderLayout>
  );
});
