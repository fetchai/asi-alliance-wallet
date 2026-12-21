import {
  encodeCardanoUiError,
  getBlockfrostConfigSource,
  getBlockfrostChainNameFromNetwork,
  wasRateLimitedRecently,
  isBlockfrostRateLimitError,
  CardanoNetwork,
  UserBlockfrostPrefs,
} from "@keplr-wallet/cardano";
export interface BlockfrostLimitPresentation {
  activeKeySource: "builtin" | "custom" | "none";
  showBuiltinLimitCta: boolean;
  showUserKeyLimitWarning: boolean;
}
export function getBlockfrostLimitPresentation(
  network: CardanoNetwork,
  prefs?: UserBlockfrostPrefs,
  forceRateLimited = false
): BlockfrostLimitPresentation {
  const activeKeySource = getBlockfrostConfigSource(network, prefs);
  const limited =
    forceRateLimited ||
    wasRateLimitedRecently(getBlockfrostChainNameFromNetwork(network));
  return {
    activeKeySource,
    showBuiltinLimitCta: limited && activeKeySource === "builtin",
    showUserKeyLimitWarning: limited && activeKeySource === "custom",
  };
}
/** Existing send error codes remain available to foreground callers without raw SDK diagnostics. */
export function encodeCardanoSendError(
  error: unknown,
  presentation?: BlockfrostLimitPresentation
): string | undefined {
  const readinessFailure =
    error instanceof Error &&
    (error.message.startsWith("cardano_runtime_not_ready:") ||
      [
        "Timeout has occurred",
        "Balance fetch timeout",
        "wallet_syncing",
      ].includes(error.message));
  const recentQuota =
    !!presentation &&
    (presentation.showBuiltinLimitCta || presentation.showUserKeyLimitWarning);
  if (!isBlockfrostRateLimitError(error) && !(recentQuota && readinessFailure))
    return undefined;
  if (presentation?.activeKeySource === "builtin")
    return encodeCardanoUiError(
      "blockfrost_builtin_limit",
      "Blockfrost usage limit reached"
    );
  if (presentation?.activeKeySource === "custom")
    return encodeCardanoUiError(
      "blockfrost_user_limit",
      "Blockfrost usage limit reached"
    );
  return "blockfrost_quota_exceeded";
}
