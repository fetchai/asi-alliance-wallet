import { IconButton } from "components/new/button/icon";
import { XmarkIcon } from "components/new/icon/xmark";
import React, { FunctionComponent } from "react";
import {
  Dimensions,
  Platform,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from "react-native";
import Modal from "react-native-modal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStyle } from "styles/index";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardAwareScrollView } from "react-native-keyboard-aware-scroll-view";
import Toast from "react-native-toast-message";
import { toastConfig } from "utils/toast-config";

export const CardModal: FunctionComponent<
  React.PropsWithChildren<{
    isOpen: boolean;
    title?: string;
    close?: () => void;
    showCloseButton?: boolean;
    childrenContainerStyle?: ViewStyle;
    cardStyle?: ViewStyle;
    titleStyle?: ViewStyle;
    disableGesture?: boolean;
  }>
> = ({
  isOpen,
  title,
  close,
  showCloseButton = true,
  children,
  childrenContainerStyle,
  cardStyle,
  titleStyle,
}) => {
  const style = useStyle();
  const insets = useSafeAreaInsets();
  const isAndroid = Platform.OS === "android";
  const bottomInset = isAndroid
    ? (insets.bottom > 0 ? insets.bottom : 48) + 30
    : 0;
  const windowHeight = Dimensions.get("window").height;

  return (
    <Modal
      testID={"modal"}
      isVisible={isOpen}
      style={{
        justifyContent: "flex-end",
        margin: 0,
      }}
      onBackButtonPress={close}
      onBackdropPress={close}
      animationIn={"slideInUp"}
      animationOut={"slideOutDown"}
      animationInTiming={500}
      animationOutTiming={500}
      backdropColor={style.get("color-dark").color}
      // Android edge-to-edge: without this the sheet stays under the keyboard.
      // KeyboardSpacerView is iOS-only; KeyboardAware needs enableOnAndroid.
      avoidKeyboard={isAndroid}
      {...(isAndroid
        ? {
            statusBarTranslucent: true,
            deviceHeight: Dimensions.get("screen").height,
          }
        : {})}
    >
      <GestureHandlerRootView style={{ flex: 1, justifyContent: "flex-end" }}>
        <View
          style={[
            StyleSheet.flatten([
              style.flatten([
                "background-color-white",
                "border-radius-top-left-32",
                "border-radius-top-right-32",
                "overflow-hidden",
              ]),
            ]) as ViewStyle,
            {
              maxHeight: windowHeight - 24,
              ...(isAndroid ? { paddingBottom: bottomInset } : {}),
            },
            cardStyle,
          ]}
        >
          {title || showCloseButton ? (
            <View
              style={
                style.flatten([
                  "flex-row",
                  "items-center",
                  "justify-between",
                  "margin-x-28",
                  "margin-top-24",
                ]) as ViewStyle
              }
            >
              {title ? (
                <Text
                  style={
                    StyleSheet.flatten([
                      style.flatten([
                        "subtitle2",
                        "color-text-high",
                        "color-dark",
                        "flex-3",
                      ]),
                      titleStyle,
                    ]) as ViewStyle
                  }
                >
                  {title}
                </Text>
              ) : null}
              {showCloseButton && close ? (
                <View style={style.flatten(["flex-1", "items-end"])}>
                  <IconButton
                    icon={<XmarkIcon color={"black"} />}
                    backgroundBlur={false}
                    blurIntensity={20}
                    borderRadius={50}
                    iconStyle={
                      style.flatten([
                        "width-32",
                        "height-32",
                        "items-center",
                        "justify-center",
                        "border-width-1",
                        "border-color-gray-200",
                      ]) as ViewStyle
                    }
                    onPress={() => close()}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          <KeyboardAwareScrollView
            enableOnAndroid
            keyboardShouldPersistTaps="handled"
            extraScrollHeight={isAndroid ? 24 : 0}
            style={StyleSheet.flatten([
              style.flatten(["padding-x-20", "margin-top-24"]) as ViewStyle,
              childrenContainerStyle,
            ])}
          >
            {children}
            {!isAndroid ? (
              <View
                style={style.flatten(["height-page-double-pad"]) as ViewStyle}
              />
            ) : null}
          </KeyboardAwareScrollView>
        </View>
      </GestureHandlerRootView>
      {/* Rendered inside the modal so toasts appear above the native modal layer */}
      <Toast config={toastConfig} />
    </Modal>
  );
};
