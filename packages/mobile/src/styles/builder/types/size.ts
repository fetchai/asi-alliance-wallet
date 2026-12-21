import type { DimensionValue } from "react-native";
export type StyleBuilderWidthDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `width-${string & K}`]: {
    width: DimensionValue;
  };
};

export type StyleBuilderMinWidthDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `min-width-${string & K}`]: {
    minWidth: DimensionValue;
  };
};

export type StyleBuilderMaxWidthDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `max-width-${string & K}`]: {
    maxWidth: DimensionValue;
  };
};

export type StyleBuilderHeightDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `height-${string & K}`]: {
    height: DimensionValue;
  };
};

export type StyleBuilderMinHeightDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `min-height-${string & K}`]: {
    minHeight: DimensionValue;
  };
};

export type StyleBuilderMaxHeightDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `max-height-${string & K}`]: {
    maxHeight: DimensionValue;
  };
};

export type StyleBuilderSizeDefinitions<
  Widths extends Record<string, DimensionValue>,
  Heights extends Record<string, DimensionValue>
> = StyleBuilderWidthDefinitions<Widths> &
  StyleBuilderMinWidthDefinitions<Widths> &
  StyleBuilderMaxWidthDefinitions<Widths> &
  StyleBuilderHeightDefinitions<Heights> &
  StyleBuilderMinHeightDefinitions<Heights> &
  StyleBuilderMaxHeightDefinitions<Heights>;
