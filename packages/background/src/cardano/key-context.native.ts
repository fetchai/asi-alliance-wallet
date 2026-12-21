/**
 * Android/iOS Cardano key-derivation boundary. It never imports the Cardano
 * SDK, so no Node WASM or fs loading path can enter the Metro graph through
 * the vault adapter.
 */

/** Mirrors CARDANO_KEY_CONTEXT_DEADLINE_MS in @keplr-wallet/cardano. */
export const CARDANO_KEY_CONTEXT_DEADLINE_MS = 10_000;

/** Stable rejection for routes with no native Cardano runtime. */
export const CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE =
  "cardano_runtime_unavailable_on_mobile";

/** The native port advertises the SDK derivation as unavailable. */
export const cardanoKeyDerivationAvailable: boolean = false;

/** Rejects explicitly; no secret access, derivation or SDK load ever runs. */
export function deriveCardanoKey(
  _params: {
    mnemonicWords: string[];
    chainId: string;
    accountIndex: number;
  },
  _deadlineMs: number
): never {
  throw new Error(CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE);
}
