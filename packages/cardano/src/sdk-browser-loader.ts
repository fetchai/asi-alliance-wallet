export { createPersistentCacheStorage } from "@cardano-sdk/web-extension";
export { CIP20, minAdaRequired } from "@cardano-sdk/tx-construction";
/** Browser platform artifact is emitted as ESM, retaining the async WASM boundary. */
import type { CryptoSdk, KeyManagementSdk, WalletSdk } from "./sdk-loader";
export { AddressType, KeyRole } from "@cardano-sdk/key-management";
let moduleFlight: Promise<typeof import("./sdk-software-facade")> | undefined;
function loadSoftwareSdk() {
  if (!moduleFlight) {
    // MV3 cannot import a new script after installation. Keep the software JS
    // registered in the worker bundle; evaluate it lazily through this promise.
    const flight = import(/*! webpackMode: "eager" */ "./sdk-software-facade");
    moduleFlight = flight;
    flight.catch(() => {
      if (moduleFlight === flight) moduleFlight = undefined;
    });
  }
  return moduleFlight;
}
export async function loadKeyManagement(): Promise<KeyManagementSdk> {
  const sdk = await loadSoftwareSdk();
  return {
    InMemoryKeyAgent: sdk.InMemoryKeyAgent,
    Bip32Account: sdk.Bip32Account,
    util: {
      createAsyncKeyAgent: sdk.createAsyncKeyAgent,
      createTxInKeyPathMap: sdk.createTxInKeyPathMap,
      createBip32Ed25519Witnesser: sdk.createBip32Ed25519Witnesser,
    },
  };
}
export async function loadWalletSdk(): Promise<WalletSdk> {
  return loadSoftwareSdk();
}
export async function loadCryptoSdk(): Promise<CryptoSdk> {
  return loadSoftwareSdk();
}
