export interface CardanoKnownBalance {
  quantity: string | undefined;
  known: boolean;
  coinMinimalDenom: string;
  coinDenom: string;
  coinDecimals: number | undefined;
}
