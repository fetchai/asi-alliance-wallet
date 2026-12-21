import React, { FunctionComponent, useState } from "react";
import { Card } from "@components-v2/card";
import { SearchBar } from "@components-v2/search-bar";
import { getFilteredWallets } from "@utils/filters";
import { formatAddress } from "@utils/format";
import { observer } from "mobx-react-lite";
import { useIntl } from "react-intl";
import { useStore } from "../../stores";
import style from "./style.module.scss";
import { Skeleton } from "@components-v2/skeleton-loader";
import { resolveWalletPickerItemState } from "../../utils/resolve-wallet-picker-item-state";
import { useWalletPickerAddressSync } from "../keyring-dev/use-wallet-picker-address-sync";
import { NoResults } from "@components-v2/no-results";
import { getKeyInfoSocial, isPrivateKeyType } from "@utils/index";

interface YourWalletProps {
  selectWalletFromList: (recipient: string) => void;
  onBackButton: () => void;
}

export const YourWallets: FunctionComponent<YourWalletProps> = observer(
  ({ selectWalletFromList, onBackButton }) => {
    const [searchTerm, setSearchTerm] = useState("");

    const intl = useIntl();
    const { chainStore, keyRingStore, addressCacheSyncManager } = useStore();

    const chainId = chainStore.current.chainId;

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

    const keyRingList = keyRingStore.keyInfos.filter(
      (keyStore) => !keyStore.isSelected
    );

    return (
      <div className={style["container"]}>
        {canRetry &&
          Object.values(rowsById).some(
            (row) => row.state === "error" || row.state === "stale"
          ) && (
            <button type="button" onClick={() => void retry()}>
              Retry addresses
            </button>
          )}
        <SearchBar
          valuesArray={keyRingList}
          searchTerm={searchTerm}
          onSearchTermChange={setSearchTerm}
          filterFunction={getFilteredWallets}
          emptyContent={<NoResults />}
          disabled={keyRingList?.length === 0}
          renderResult={(keyStore) => {
            const nameByChain = keyStore.insensitive?.keyRingMeta?.[
              "nameByChain"
            ]
              ? JSON.parse(keyStore.insensitive?.keyRingMeta?.["nameByChain"])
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
                subheading={
                  resolveWalletPickerItemState(rowsById[keyStore.id])
                    .loading ? (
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
                  padding: "18px 16px",
                }}
                disabled={
                  !resolveWalletPickerItemState(rowsById[keyStore.id]).clickable
                }
                onClick={async (e: any) => {
                  const row = rowsById[keyStore.id];
                  const address = row?.state === "ready" ? row.address : "";
                  if (address) {
                    e.preventDefault();
                    selectWalletFromList(address);
                    onBackButton?.();
                  }
                }}
              />
            );
          }}
        />
        {keyRingList?.length === 0 && (
          <NoResults
            message="You don’t have any other wallets added"
            styles={{
              height: "320px",
              rowGap: "0px",
            }}
            contentStyles={{
              color: "var(--font-dark)",
              textAlign: "center",
              fontSize: "24px",
              lineHeight: "34px",
              width: "320px",
            }}
            icon={
              <img
                src={require("@assets/svg/wireframe/no-address.svg")}
                alt=""
              />
            }
          />
        )}
      </div>
    );
  }
);
