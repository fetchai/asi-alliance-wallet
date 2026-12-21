import type { CardanoFinancialSnapshot } from "@keplr-wallet/background";
export type {
  CardanoFinancialSnapshot,
  CardanoFinancialAsset,
} from "@keplr-wallet/background";
export interface CardanoFinancialContext {
  vaultId: string;
  chainId: string;
  accountIndex: number;
  address: string;
  /** Includes foreground settled selection/network epochs, even across A→B→A. */
  revision: string;
}
export type CardanoFinancialRead = (
  chainId: string
) => Promise<CardanoFinancialSnapshot>;
