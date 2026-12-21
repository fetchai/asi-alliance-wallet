import { canonical, isHex, persistenceHash } from "../../vault/persistence";
import { KeyStore } from "./crypto";

/** Only recognized upstream released input. Never normalize or overwrite source bytes. */
export function readReleasedWallets(value: unknown): KeyStore[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error(
      "Unrecognized upstream legacy collection; preserved for recovery"
    );
  for (const wallet of value) {
    if (
      !wallet ||
      typeof wallet !== "object" ||
      ![undefined, "mnemonic", "privateKey", "ledger"].includes(wallet.type) ||
      (wallet.curve !== undefined && wallet.curve !== "secp256k1")
    )
      throw new Error(
        "Unknown upstream legacy wallet type; preserved for recovery"
      );
    const crypto = wallet.crypto;
    if (
      !crypto ||
      crypto.cipher !== "aes-128-ctr" ||
      !["scrypt", "sha256", "pbkdf2"].includes(crypto.kdf) ||
      !isHex(crypto.ciphertext) ||
      !isHex(crypto.mac, 32) ||
      !isHex(crypto.cipherparams?.iv, 16) ||
      !crypto.kdfparams ||
      typeof crypto.kdfparams.salt !== "string" ||
      !crypto.kdfparams.salt ||
      (wallet.meta !== undefined &&
        (!wallet.meta ||
          typeof wallet.meta !== "object" ||
          Array.isArray(wallet.meta))) ||
      (wallet.coinTypeForChain !== undefined &&
        (!wallet.coinTypeForChain ||
          typeof wallet.coinTypeForChain !== "object" ||
          Array.isArray(wallet.coinTypeForChain)))
    )
      throw new Error(
        "Malformed upstream legacy wallet; preserved for recovery"
      );
  }
  for (const wallet of value) {
    if (wallet.meta?.name !== undefined && typeof wallet.meta.name !== "string")
      throw new Error("Malformed upstream wallet name; preserved for recovery");
    for (const [identifier, coin] of Object.entries(
      wallet.coinTypeForChain ?? {}
    )) {
      if (
        !identifier ||
        !Number.isSafeInteger(coin) ||
        Number(coin) < 0 ||
        Number(coin) >= 0x80000000
      )
        throw new Error(
          "Malformed upstream coin override; preserved for recovery"
        );
    }
  }
  // Also rejects non-JSON/undefined/torn values, without reading experimental formats.
  canonical(value);
  return value;
}
export function releasedFingerprint(wallet: KeyStore): string {
  // Fingerprint immutable ciphertext envelope rather than ID or decrypted material.
  return persistenceHash(wallet.crypto);
}
export function releasedSelectionIndex(
  wallets: KeyStore[],
  selected: unknown
): number {
  if (selected == null) return 0;
  const selectedWallet = readReleasedWallets([selected])[0];
  const fingerprint = releasedFingerprint(selectedWallet);
  const matches = wallets
    .map((wallet, index) => ({ wallet, index }))
    .filter(
      ({ wallet }) =>
        releasedFingerprint(wallet) === fingerprint &&
        wallet.type === selectedWallet.type
    );
  if (matches.length !== 1)
    throw new Error(
      "Ambiguous or torn upstream legacy selection; preserved for recovery"
    );
  return matches[0].index;
}
