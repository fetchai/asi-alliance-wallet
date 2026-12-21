// Public props consumed by mobile, verified against react-native-gifted-charts 1.3.30.
import type { ComponentType, ReactNode } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";

export interface LineChartPoint {
  value: number;
  date?: string;
}

interface LineChartProps {
  data: LineChartPoint[];
  height?: number;
  areaChart?: boolean;
  curved?: boolean;
  isAnimated?: boolean;
  hideDataPoints?: boolean;
  adjustToWidth?: boolean;
  thickness?: number;
  initialSpacing?: number;
  endSpacing?: number;
  showFractionalValues?: boolean;
  maxValue?: number;
  yAxisOffset?: number;
  noOfSections?: number;
  disableScroll?: boolean;
  yAxisThickness?: number;
  yAxisColor?: string;
  hideYAxisText?: boolean;
  yAxisTextStyle?: StyleProp<TextStyle>;
  yAxisLabelWidth?: number;
  formatYLabel?: (label: string) => string;
  xAxisThickness?: number;
  hideRules?: boolean;
  lineGradient?: boolean;
  color?: string;
  pointerConfig?: {
    pointerStripUptoDataPoint?: boolean;
    pointerStripColor?: string;
    strokeDashArray?: number[];
    pointerColor?: string;
    pointerLabelHeight?: number;
    activatePointersOnLongPress?: boolean;
    autoAdjustPointerLabelPosition?: boolean;
    showPointerStrip?: boolean;
    pointerEvents?: ViewStyle["pointerEvents"];
    pointerLabelComponent?: (items: LineChartPoint[]) => ReactNode;
  };
}

interface PieChartProps {
  data: Array<{ value: number; color?: string; focused?: boolean }>;
  donut?: boolean;
  sectionAutoFocus?: boolean;
  radius?: number;
  innerRadius?: number;
  innerCircleColor?: string;
  focusOnPress?: boolean;
}

export const LineChart: ComponentType<LineChartProps>;
export const PieChart: ComponentType<PieChartProps>;
