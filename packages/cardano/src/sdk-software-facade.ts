/** Named real software exports let ESM DCE omit unused hardware restore paths. */
import {
  InMemoryKeyAgent,
  Bip32Account,
  util,
} from "@cardano-sdk/key-management";
export { InMemoryKeyAgent, Bip32Account };
export { SodiumBip32Ed25519 } from "@cardano-sdk/crypto";
export {
  createPersonalWallet,
  createWalletUtil,
  storage,
  DEFAULT_POLLING_CONFIG,
} from "@cardano-sdk/wallet";
export const createAsyncKeyAgent = util.createAsyncKeyAgent;
export const createBip32Ed25519Witnesser = util.createBip32Ed25519Witnesser;
export const createTxInKeyPathMap = util.createTxInKeyPathMap;
