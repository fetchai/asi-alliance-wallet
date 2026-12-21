/* Resolves the published package entry and exercises the real SDK; no mocks. */
const fs = require("node:fs");
const path = require("node:path");

test("resolves built public package and real SDK exports", async () => {
  const consumerRequire = require("node:module").createRequire(
    path.resolve(__dirname, "../../background/package.json")
  );
  const entry = consumerRequire.resolve("@keplr-wallet/cardano");
  expect(entry).toBe(path.resolve(__dirname, "../build/index.js"));
  const manifest = require("../package.json");
  expect(fs.existsSync(path.resolve(__dirname, "..", manifest.types))).toBe(
    true
  );
  const api = consumerRequire("@keplr-wallet/cardano");
  expect(typeof api.CardanoKeyContext.create).toBe("function");
  expect(typeof api.CardanoWalletManager.create).toBe("function");
  const crypto = require("@cardano-sdk/crypto");
  const keys = require("@cardano-sdk/key-management");
  expect(typeof keys.InMemoryKeyAgent.fromBip39MnemonicWords).toBe("function");
  expect(await crypto.SodiumBip32Ed25519.create()).toBeDefined();
});
