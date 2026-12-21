import type {
  BlockfrostLimitPresentation,
  CardanoHistoryState,
} from "@keplr-wallet/background";

export const BLOCKFROST_RATE_LIMIT_FALLBACK =
  "Blockfrost API key usage limit has been reached. Please try again later.";
type State =
  | CardanoHistoryState
  | "temporarily_unavailable"
  | "provider_error"
  | undefined;
export const isTransientState = (state: State): boolean =>
  state === "syncing" ||
  state === "temporarily_unavailable" ||
  state === "stale";
export const getStateErrorMessage = (
  state: State,
  error?: string,
  presentation?: BlockfrostLimitPresentation
): string => {
  if (state === "blockfrost_rate_limited") {
    if (presentation?.showUserKeyLimitWarning)
      return "Your Blockfrost API key has reached its usage limit. Try again later or use a different key.";
    if (presentation?.showBuiltinLimitCta)
      return "The built-in Blockfrost API key has reached its usage limit. Add your own key to continue using Cardano features.";
    return BLOCKFROST_RATE_LIMIT_FALLBACK;
  }
  if (state === "provider_error" || state === "provider_unavailable")
    return error || "Cardano provider unavailable";
  return error || "Transaction history unavailable";
};
