import {
  CARDANO_KEY_CONTEXT_DEADLINE_MS,
  CardanoKeyContext,
} from "@keplr-wallet/cardano";

export { CARDANO_KEY_CONTEXT_DEADLINE_MS };

/** Stable rejection for routes with no native Cardano runtime. */
export const CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE =
  "cardano_runtime_unavailable_on_mobile";

/** Node/extension path keeps the real SDK key derivation. */
export const cardanoKeyDerivationAvailable: boolean = true;

/** Delegates to the real SDK with the same deadline and promise semantics. */
export function deriveCardanoKey(
  params: {
    mnemonicWords: string[];
    chainId: string;
    accountIndex: number;
  },
  deadlineMs: number
) {
  return CardanoKeyContext.derive(params, deadlineMs);
}
