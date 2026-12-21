export { createPersistentCacheStorage } from "@cardano-sdk/web-extension";
export { CIP20, minAdaRequired } from "@cardano-sdk/tx-construction";
/** Node platform: load only public installed SDK packages. No runtime instances are cached. */
export { AddressType, KeyRole } from "@cardano-sdk/key-management";
export type KeyManagementSdk = Pick<
  typeof import("@cardano-sdk/key-management"),
  "InMemoryKeyAgent" | "Bip32Account"
> & {
  util: Pick<
    typeof import("@cardano-sdk/key-management").util,
    | "createAsyncKeyAgent"
    | "createBip32Ed25519Witnesser"
    | "createTxInKeyPathMap"
  >;
};
export type WalletSdk = Pick<
  typeof import("@cardano-sdk/wallet"),
  | "createPersonalWallet"
  | "createWalletUtil"
  | "storage"
  | "DEFAULT_POLLING_CONFIG"
>;
export type CryptoSdk = Pick<
  typeof import("@cardano-sdk/crypto"),
  "SodiumBip32Ed25519"
>;
export async function loadKeyManagement(): Promise<KeyManagementSdk> {
  return import("@cardano-sdk/key-management");
}
export async function loadWalletSdk(): Promise<WalletSdk> {
  return import("@cardano-sdk/wallet");
}
export async function loadCryptoSdk(): Promise<CryptoSdk> {
  return import("@cardano-sdk/crypto");
}
