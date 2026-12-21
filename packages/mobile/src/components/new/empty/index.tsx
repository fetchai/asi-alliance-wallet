import React, { FunctionComponent, ReactElement } from "react";
import { TextStyle, StyleSheet, Text, View, ViewStyle } from "react-native";
import { SearchIcon } from "../icon/search-icon";
import { useStyle } from "styles/index";

export const EmptyView: FunctionComponent<{
  text?: string;
  icon?: ReactElement;
  containerStyle?: ViewStyle;
  textStyle?: ViewStyle;
}> = ({ text = "No search data", icon, containerStyle, textStyle }) => {
  const style = useStyle();
  return (
    <View
      style={StyleSheet.flatten<ViewStyle>([
        style.flatten(["items-center", "justify-center"]),
        containerStyle,
      ])}
    >
      {icon ? (
        icon
      ) : (
        <SearchIcon
          color={style.flatten(["color-platinum-100"]).color}
          size={56}
        />
      )}
      <Text
        style={StyleSheet.flatten<TextStyle>([
          style.flatten([
            "subtitle2",
            "color-gray-100",
            "dark:color-platinum-300",
            "margin-18",
          ]),
          textStyle,
        ])}
      >
        {text}
      </Text>
    </View>
  );
};
