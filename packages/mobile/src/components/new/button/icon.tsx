import React, { FunctionComponent, ReactElement } from "react";
import { TextStyle, StyleSheet, Text, View, ViewStyle } from "react-native";
import { BlurBackground } from "components/new/blur-background/blur-background";
import { useStyle } from "styles/index";

export const IconButton: FunctionComponent<{
  containerStyle?: ViewStyle;
  iconStyle?: ViewStyle;
  bottomTextStyle?: ViewStyle;
  icon: ReactElement | undefined;
  bottomText?: string;
  backgroundBlur?: boolean;
  blurIntensity?: number;
  borderRadius?: number;
  disable?: boolean;
  onPress?: () => void;
}> = ({
  containerStyle,
  iconStyle,
  bottomTextStyle,
  icon,
  bottomText,
  backgroundBlur,
  blurIntensity = 30,
  borderRadius = 50,
  disable = false,
  onPress,
}) => {
  const style = useStyle();
  return (
    <View style={containerStyle}>
      <BlurBackground
        borderRadius={borderRadius}
        backgroundBlur={backgroundBlur}
        blurIntensity={!disable ? blurIntensity : blurIntensity}
        containerStyle={iconStyle}
        onPress={disable ? undefined : onPress}
      >
        {icon}
      </BlurBackground>
      {bottomText ? (
        <Text
          style={StyleSheet.flatten<TextStyle>([
            style.flatten([disable ? "color-white@20%" : "color-white"]),
            bottomTextStyle,
          ])}
        >
          {bottomText}
        </Text>
      ) : null}
    </View>
  );
};
