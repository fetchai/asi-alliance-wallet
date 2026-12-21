/** Shared offline Cardano result, independent of legacy KeyStore. */
export const CARDANO_PURPOSE = 1852;
export interface Key {
  algo: string;
  pubKey: Uint8Array;
  address: Uint8Array;
  isKeystone: boolean;
  isNanoLedger: boolean;
}
