import React, { FunctionComponent } from "react";
import { StyleSheet, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";

export const Divider: FunctionComponent<{
  containerStyle?: ViewStyle;
}> = ({ containerStyle }) => {
  const style = useStyle();
  return (
    <View
      style={StyleSheet.flatten<ViewStyle>([
        style.flatten(["height-half", "width-1", "background-color-white@20%"]),
        containerStyle,
      ])}
    />
  );
};
