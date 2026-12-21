import scrypt from "scrypt-js";
import { Buffer } from "buffer/";
import type { CommonCrypto } from "../../../background/src/keyring/legacy/types";
import { runScryptExclusive } from "./scrypt-queue";

/** Legacy keystore derivation only. Modern vault passwords use PBKDF2. */
export const queuedScrypt: CommonCrypto["scrypt"] = (text, params) =>
  runScryptExclusive(async (signal, reportProgress) => {
    // Allocate secrets only when this job actually owns the working-set slot.
    if (signal.aborted) throw new Error("Scrypt operation aborted");
    const password = Buffer.from(text);
    let salt: Uint8Array | undefined;
    try {
      salt = Buffer.from(params.salt, "hex");
      const derived = await scrypt.scrypt(
        password,
        salt,
        params.n,
        params.r,
        params.p,
        params.dklen,
        () => {
          reportProgress();
          // scrypt-js acknowledges cancellation on its next incremental tick.
          return signal.aborted;
        }
      );
      // Completion may race the watchdog. Never publish a late derived key.
      if (signal.aborted) {
        derived.fill(0);
        throw new Error("Scrypt operation aborted");
      }
      return derived;
    } finally {
      password.fill(0);
      salt?.fill(0);
    }
  });
