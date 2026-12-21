import type { AppCurrency } from "@keplr-wallet/types";
import type { CardanoFinancialAsset } from "./types";
export function cardanoAssetDenom(asset: CardanoFinancialAsset): string {
  return `cardanonative:${asset.assetId}:${
    asset.assetName || asset.assetId.slice(56) || asset.assetId
  }`;
}
export function cardanoAssetCurrency(
  asset: CardanoFinancialAsset
): AppCurrency & { isNft?: boolean } {
  return {
    coinDenom:
      asset.ticker ||
      asset.name ||
      asset.fingerprint ||
      asset.assetId.slice(0, 12),
    coinMinimalDenom: cardanoAssetDenom(asset),
    coinDecimals: asset.decimals ?? 0,
    coinImageUrl: asset.imageUrl,
    isNft: asset.isNft,
  };
}
