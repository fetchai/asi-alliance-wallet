import React, { FunctionComponent } from "react";
import { CardModal } from "modals/card";
import { StyleSheet, Text, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { IconButton } from "components/new/button/icon";
import { EditIcon } from "../icon/edit";
import { DeleteIcon } from "../icon/color-delete";
import { RectButton } from "components/rect-button";
import { BlurBackground } from "components/new/blur-background/blur-background";
import { useStore } from "stores/index";

export enum ManageAddressOption {
  renameAddress,
  deleteAddress,
}

export const ManageAddressCardModel: FunctionComponent<{
  isOpen: boolean;
  close: () => void;
  title: string;
  onSelectWallet: (option: ManageAddressOption) => void;
}> = ({ close, title, isOpen, onSelectWallet }) => {
  const style = useStyle();
  const { analyticsStore } = useStore();

  if (!isOpen) {
    return null;
  }

  return (
    <CardModal
      isOpen={isOpen}
      title={title}
      disableGesture={true}
      close={() => close()}
    >
      <View style={style.flatten([]) as ViewStyle}>
        <BlurBackground
          borderRadius={12}
          backgroundBlur={false}
          blurIntensity={0}
          containerStyle={StyleSheet.flatten<ViewStyle>([
            style.flatten(["margin-bottom-6"]),
            { backgroundColor: "#f6f6f6" },
          ])}
        >
          <RectButton
            onPress={() => {
              onSelectWallet(ManageAddressOption.renameAddress);
            }}
            style={style.flatten(["border-radius-12"]) as ViewStyle}
            activeOpacity={0.5}
            underlayColor={"#e0e0e0"}
          >
            <View
              style={
                style.flatten([
                  "flex-row",
                  "items-center",
                  "padding-18",
                ]) as ViewStyle
              }
            >
              <IconButton
                backgroundBlur={false}
                icon={<EditIcon size={18} />}
                iconStyle={style.flatten(["padding-0"]) as ViewStyle}
              />
              <Text
                style={
                  style.flatten([
                    "body2",
                    "color-dark",
                    "margin-left-18",
                  ]) as ViewStyle
                }
              >
                Rename
              </Text>
            </View>
          </RectButton>
        </BlurBackground>
        <BlurBackground
          borderRadius={12}
          backgroundBlur={false}
          blurIntensity={0}
          containerStyle={StyleSheet.flatten<ViewStyle>([
            { backgroundColor: "#f6f6f6" },
          ])}
        >
          <RectButton
            onPress={() => {
              onSelectWallet(ManageAddressOption.deleteAddress);
            }}
            style={style.flatten(["border-radius-12"]) as ViewStyle}
            activeOpacity={0.5}
            underlayColor={"#e0e0e0"}
          >
            <View
              style={
                style.flatten([
                  "flex-row",
                  "items-center",
                  "padding-18",
                ]) as ViewStyle
              }
            >
              <IconButton
                backgroundBlur={false}
                icon={<DeleteIcon size={17} />}
                iconStyle={style.flatten(["padding-0"]) as ViewStyle}
                onPress={() =>
                  analyticsStore.logEvent("delete_address_icon_click")
                }
              />
              <Text
                style={
                  style.flatten([
                    "body2",
                    "color-orange-400",
                    "margin-left-18",
                  ]) as ViewStyle
                }
              >
                Delete address
              </Text>
            </View>
          </RectButton>
        </BlurBackground>
      </View>
    </CardModal>
  );
};
