import type { CardanoFinancialAsset } from "./types";
import { cardanoAssetCurrency } from "./asset-info";
export const cardanoTokenBalance = (asset: CardanoFinancialAsset) => ({
  asset,
  quantity: asset.quantity,
  known: true,
  currency: cardanoAssetCurrency(asset),
});
