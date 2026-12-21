import React, { FunctionComponent } from "react";
import { TextStyle, StyleSheet, Text, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { BlurBackground } from "components/new/blur-background/blur-background";
import { RectButton } from "components/rect-button";
import { useStore } from "stores/index";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { observer } from "mobx-react-lite";
import { SkeletonRow } from "./skeleton-row";
import { KeyInfo } from "@keplr-wallet/background";
import { SimpleAppleIcon } from "../icon/simple-apple";
import { SimpleGoogleIcon } from "../icon/simple-google";
import { YourWalletsAddressRows } from "./your-wallets-address-sync";

import { getKeyRingNameByChain } from "utils/format/format";

const getOptionIcon = (keyInfo: KeyInfo, style: any) => {
  const socialIconStyle = {
    ...style.flatten([
      "border-width-1",
      "border-radius-4",
      "width-24",
      "height-20",
      "items-center",
      "justify-center",
      "margin-left-6",
    ]),
    borderColor: "#a1a3a3",
  } as ViewStyle;

  if (keyInfo.type === "ledger") {
    return (
      <View
        style={
          {
            ...style.flatten([
              "margin-left-6",
              "border-width-1",
              "border-radius-4",
              "items-center",
              "justify-center",
            ]),
            borderColor: "#a1a3a3",
          } as ViewStyle
        }
      >
        <Text
          style={StyleSheet.flatten<TextStyle>([
            style.flatten([
              "font-medium",
              "color-dark",
              "margin-x-4",
              "margin-y-1",
              "text-center",
            ]),
            { fontSize: 10, textTransform: "uppercase" },
          ])}
        >
          ledger
        </Text>
      </View>
    );
  }

  if (keyInfo.type === "privateKey" || keyInfo.type === "private-key") {
    const meta = keyInfo.insensitive?.["keyRingMeta"] as
      | {
          email?: string;
          socialType?: string;
          web3Auth?: { type?: string; email?: string };
        }
      | undefined;
    const email = meta?.email || meta?.web3Auth?.email;
    const socialType = meta?.socialType || meta?.web3Auth?.type;
    if (email && socialType === "apple") {
      return (
        <View style={socialIconStyle}>
          <SimpleAppleIcon />
        </View>
      );
    }
    if (email && socialType === "google") {
      return (
        <View style={socialIconStyle}>
          <SimpleGoogleIcon />
        </View>
      );
    }
  }

  return null;
};

export const YourWalletsTab: FunctionComponent<{
  isLoadingWallets: boolean;
  walletRowsById: YourWalletsAddressRows;
  onSelectRecipient: (address: string) => void;
  close: () => void;
}> = observer(
  ({ isLoadingWallets, walletRowsById, onSelectRecipient, close }) => {
    const style = useStyle();
    const { chainStore, keyRingStore } = useStore();
    const chainId = chainStore.current.chainId;

    // Projection: wallets are listed from `keyInfos` (minus the
    // selected vault) and keyed by `keyInfo.id` (= vaultId), never by index.
    const otherWallets = keyRingStore.keyInfos.filter((k) => !k.isSelected);

    if (isLoadingWallets) {
      return (
        <View>
          {[0, 1].map((i) => (
            <SkeletonRow key={i} />
          ))}
        </View>
      );
    }

    return (
      <View>
        {otherWallets.map((keyInfo) => {
          const nameByChain = getKeyRingNameByChain(keyInfo);
          const accountName =
            nameByChain?.[chainId] || keyInfo.name || "Fetch Account";
          // Identity binding: the address shown here is the one produced for
          // this exact vaultId on this chain (./your-wallets-address-sync).
          const row = walletRowsById[keyInfo.id];
          const address = row?.state === "ready" ? row.address : undefined;
          const optionIcon = getOptionIcon(keyInfo, style);

          return (
            <BlurBackground
              key={keyInfo.id}
              borderRadius={12}
              blurIntensity={0}
              containerStyle={StyleSheet.flatten<ViewStyle>([
                style.flatten(["margin-bottom-4", "background-color-gray-5"]),
              ])}
            >
              <RectButton
                onPress={() => {
                  if (address) {
                    onSelectRecipient(address);
                    close();
                  }
                }}
                enabled={!!address}
                activeOpacity={0.5}
                style={
                  style.flatten(["padding-12", "border-radius-12"]) as ViewStyle
                }
                underlayColor={"#e0e0e0"}
              >
                <View
                  style={
                    style.flatten([
                      "flex-row",
                      "items-center",
                      "padding-bottom-10",
                    ]) as ViewStyle
                  }
                >
                  <Text
                    style={style.flatten(["body3", "color-dark"]) as ViewStyle}
                  >
                    {accountName}
                  </Text>
                  {optionIcon}
                </View>
                {address ? (
                  <Text
                    style={
                      style.flatten([
                        "text-caption2",
                        "color-gray-300",
                      ]) as ViewStyle
                    }
                  >
                    {Bech32Address.shortenAddress(
                      address,
                      32,
                      chainId.startsWith("eip155:")
                    )}
                  </Text>
                ) : (
                  <Text
                    style={
                      style.flatten([
                        "text-caption2",
                        "color-gray-300",
                      ]) as ViewStyle
                    }
                  >
                    {row?.state === "error"
                      ? "Address unavailable"
                      : "Loading address..."}
                  </Text>
                )}
              </RectButton>
            </BlurBackground>
          );
        })}
      </View>
    );
  }
);
