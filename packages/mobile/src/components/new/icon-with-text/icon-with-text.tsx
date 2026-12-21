import React, { FunctionComponent } from "react";
import { TextStyle, StyleSheet, Text, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { Button } from "components/button";

export const IconWithText: FunctionComponent<
  React.PropsWithChildren<{
    icon?: React.ReactElement;
    title: string;
    subtitle: string;
    iconStyle?: ViewStyle;
    titleStyle?: TextStyle;
    subtitleStyle?: TextStyle;
    containerStyle?: ViewStyle;
    isComingSoon?: boolean;
  }>
> = ({
  icon,
  title,
  subtitle,
  iconStyle,
  titleStyle,
  subtitleStyle,
  containerStyle,
  isComingSoon = false,
  children,
}) => {
  const style = useStyle();

  return (
    <View
      style={StyleSheet.flatten<ViewStyle>([
        style.flatten(["flex-column"]),
        containerStyle,
      ])}
    >
      <View style={style.flatten(["items-center"]) as ViewStyle}>
        {icon && <View style={iconStyle}>{icon}</View>}
        {isComingSoon && (
          <Button
            text="COMING SOON"
            size="small"
            textStyle={
              style.flatten([
                "text-caption2",
                "color-white",
                "font-medium",
              ]) as ViewStyle
            }
            containerStyle={
              style.flatten([
                "background-color-indigo",
                "border-radius-4",
                "margin-16",
                "height-32",
              ]) as ViewStyle
            }
            disabled={true}
          />
        )}
        {title && (
          <Text
            style={StyleSheet.flatten<TextStyle>([
              style.flatten([
                "h6",
                "items-center",
                "margin-y-8",
                "color-dark",
                "text-center",
              ]),
              titleStyle,
            ])}
          >
            {title}
          </Text>
        )}
        {subtitle && (
          <Text
            style={StyleSheet.flatten<TextStyle>([
              style.flatten([
                "body3",
                "color-gray-200",
                "padding-y-8",
                "text-center",
                "font-medium",
              ]),
              subtitleStyle,
            ])}
          >
            {subtitle}
          </Text>
        )}
      </View>
      {children}
    </View>
  );
};
