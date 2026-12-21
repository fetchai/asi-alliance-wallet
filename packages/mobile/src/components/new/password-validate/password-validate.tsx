import React, { FunctionComponent, ReactElement } from "react";
import { TextStyle, StyleSheet, Text, View, ViewStyle } from "react-native";
import { IconButton } from "../button/icon";
import { useStyle } from "styles/index";

export const PasswordValidateView: FunctionComponent<{
  icon?: ReactElement | undefined;
  text?: string;
  containerStyle?: ViewStyle;
  iconStyle?: ViewStyle;
  textStyle?: ViewStyle;
}> = ({ icon, text, containerStyle, iconStyle, textStyle }) => {
  const style = useStyle();
  return (
    <View
      style={StyleSheet.flatten<ViewStyle>([
        style.flatten(["flex-row", "items-center", "margin-y-2"]),
        containerStyle,
      ])}
    >
      <IconButton
        icon={icon}
        backgroundBlur={false}
        iconStyle={StyleSheet.flatten<ViewStyle>([
          style.flatten(
            ["padding-6", "border-color-gray-300"],
            [icon == undefined && "border-width-1"]
          ),
          iconStyle,
        ])}
      />

      <Text
        style={StyleSheet.flatten<TextStyle>([
          style.flatten(["color-gray-300", "margin-left-10", "text-caption1"]),
          textStyle,
        ])}
      >
        {text}
      </Text>
    </View>
  );
};
