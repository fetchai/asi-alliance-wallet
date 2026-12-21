import React, { FunctionComponent } from "react";
import { View, Text, ViewStyle } from "react-native";
import { useStyle } from "styles/index";

export const Msg: FunctionComponent<
  React.PropsWithChildren<{
    title: string;
  }>
> = ({ title, children }) => {
  const style = useStyle();

  return (
    <View
      style={[
        style.flatten(["padding-16"]) as ViewStyle,
        { backgroundColor: "#f6f6f6", borderRadius: 12 },
      ]}
    >
      <Text
        style={
          style.flatten([
            "h6",
            "color-dark",
            "font-normal",
            "margin-bottom-2",
          ]) as ViewStyle
        }
      >
        {title}
      </Text>
      {children}
    </View>
  );
};
