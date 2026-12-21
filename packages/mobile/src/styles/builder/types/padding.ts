import type { DimensionValue } from "react-native";
export type StyleBuilderPaddingAllDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-${string & K}`]: {
    // There is "padding" prop on the styling,
    // but, the "flatten" method overlaps by latter prop
    // in this case, "flatten" makes {padding:0}, {paddingBottom:4}, {padding:2} as {padding:2, paddingBottom:4}
    // so the result style has the padding bottom.
    // To prevent this problem, just use all padding props to set the padding.
    paddingTop: DimensionValue;
    paddingBottom: DimensionValue;
    paddingLeft: DimensionValue;
    paddingRight: DimensionValue;
  };
};

export type StyleBuilderPaddingLeftDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-left-${string & K}`]: {
    paddingLeft: DimensionValue;
  };
};

export type StyleBuilderPaddingRightDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-right-${string & K}`]: {
    paddingRight: DimensionValue;
  };
};

export type StyleBuilderPaddingTopDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-top-${string & K}`]: {
    paddingTop: DimensionValue;
  };
};

export type StyleBuilderPaddingBottomDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-bottom-${string & K}`]: {
    paddingBottom: DimensionValue;
  };
};

export type StyleBuilderPaddingXDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-x-${string & K}`]: {
    paddingLeft: DimensionValue;
    paddingRight: DimensionValue;
  };
};

export type StyleBuilderPaddingYDefinitions<
  Sizes extends Record<string, DimensionValue>
> = {
  [K in keyof Sizes as `padding-y-${string & K}`]: {
    paddingTop: DimensionValue;
    paddingBottom: DimensionValue;
  };
};

export type StyleBuilderPaddingDefinitions<
  Sizes extends Record<string, DimensionValue>
> = StyleBuilderPaddingAllDefinitions<Sizes> &
  StyleBuilderPaddingLeftDefinitions<Sizes> &
  StyleBuilderPaddingRightDefinitions<Sizes> &
  StyleBuilderPaddingTopDefinitions<Sizes> &
  StyleBuilderPaddingBottomDefinitions<Sizes> &
  StyleBuilderPaddingXDefinitions<Sizes> &
  StyleBuilderPaddingYDefinitions<Sizes>;
