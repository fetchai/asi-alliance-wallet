const { webcrypto } = require("node:crypto");
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const { MemoryKVStore } = require("@keplr-wallet/common");
const { VaultService } = require("../build/vault");
const { KeyRingService } = require("../build/keyring/service");
const { KeyRingMnemonicService } = require("../build/keyring-mnemonic/service");
const {
  KeyRingPrivateKeyService,
} = require("../build/keyring-private-key/service");
const { KeyRingLedgerService } = require("../build/keyring-ledger/service");
const { KeyRingKeystoneService } = require("../build/keyring-keystone/service");
const { ChainsService } = require("../build/chains");
const { ChainsUIService } = require("../build/chains-ui");
const { cardanoMetadata } = require("../build/cardano");
const { Bech32Address } = require("@keplr-wallet/cosmos");
const bip39 = require("bip39");
const mnemonic = "abandon ".repeat(23) + "art";
const password = "public-cardano-keyring-password";
const hd = { account: 1, change: 0, addressIndex: 0 };
// Same embedded chain bootstrap as cardano-root.integration.cjs: real
// ChainsService + NetworkAuthority fed with cardano chain infos,
// so lazy authority hydration resolves a canonical fallback instead of
// "No chain infos available".
const currency = {
  coinDenom: "ADA",
  coinMinimalDenom: "lovelace",
  coinDecimals: 6,
};
const chain = (n) => ({
  chainId: `cardano-${n}`,
  chainName: n,
  features: ["cardano"],
  rpc: "https://provider.invalid",
  rest: "https://provider.invalid",
  bip44: { coinType: 1815 },
  bech32Config: Bech32Address.defaultBech32Config("addr"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
});
async function setup() {
  const store = new MemoryKVStore("public-cardano-keyring-" + Math.random());
  const vault = new VaultService(store);
  await vault.init();
  const analytics = { logEvent: jest.fn() },
    interaction = { dispatchEvent: jest.fn() };
  const chains = new ChainsService(
    new MemoryKVStore("chains"),
    {
      kvStore: new MemoryKVStore("legacy-chains"),
      updaterKVStore: new MemoryKVStore("updater"),
    },
    [
      chain("preview"),
      chain("preprod"),
      {
        ...chain("cosmos"),
        chainId: "cosmoshub-4",
        features: [],
        bip44: { coinType: 118 },
        bech32Config: Bech32Address.defaultBech32Config("cosmos"),
      },
    ],
    [],
    { organizationName: "public", repoName: "public", branchName: "public" },
    analytics,
    interaction
  );
  const ui = new ChainsUIService(new MemoryKVStore("chain-ui"), chains, vault);
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const service = new KeyRingService(
    new MemoryKVStore("identity"),
    {
      kvStore: new MemoryKVStore("old-wallets"),
      commonCrypto: {},
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => [],
    },
    { sendMessage: async () => undefined },
    chains,
    ui,
    interaction,
    vault,
    analytics,
    {},
    [
      mnemonicRing,
      new KeyRingPrivateKeyService(vault),
      new KeyRingLedgerService(),
      new KeyRingKeystoneService(),
    ]
  );
  await service.init();
  return { vault, service, mnemonicRing, interaction };
}
test.each([12, 15, 18, 21, 24])(
  "actual create/import caller words %s durable capability, no secret projection",
  async (length) => {
    const { vault, service } = await setup();
    const words = bip39.entropyToMnemonic(Buffer.alloc((length / 3) * 4));
    const id = await service.createMnemonicKeyRing(
      words,
      hd,
      "public",
      password
    );
    expect(vault.getVault("keyRing", id).insensitive["cardano"]).toEqual({
      version: 1,
      capability: length === 24 ? "supported" : "unsupported",
      mnemonicLength: length,
    });
    const projection = JSON.stringify(service.getKeyInfos());
    expect(projection).not.toContain(words);
    expect(projection).not.toContain("masterSeedText");
    expect(service.selectedVaultId).toBe(id);
  }
);
test("actual unlock refreshes existing vault capability without replacing identity or account", async () => {
  const { vault, service, mnemonicRing } = await setup();
  await vault.signUp(password);
  const data = await mnemonicRing.createKeyRingVault(mnemonic, hd);
  const id = await vault.addVault(
    "keyRing",
    { ...data.insensitive, keyRingType: "mnemonic", sibling: "kept" },
    data.sensitive
  );
  expect(service.cardano.capability(id)).toBe("unknown");
  await service.lockKeyRing();
  await service.unlockKeyRing(password);
  expect(service.cardano.capability(id)).toBe("supported");
  expect(vault.getVault("keyRing", id).insensitive).toMatchObject({
    bip44Path: hd,
    sibling: "kept",
  });
});
test("metadata helper excludes secrets and unsupported private-key caller remains available", async () => {
  expect(
    cardanoMetadata("mnemonic", {
      mnemonic,
      masterSeedText: "secret-public-fixture",
    })
  ).toEqual({ version: 1, capability: "supported", mnemonicLength: 24 });
  const { vault, service } = await setup();
  const id = await service.createPrivateKeyKeyRing(
    Uint8Array.from({ length: 32 }, (_, i) => i + 1),
    {},
    "public",
    password
  );
  expect(vault.getVault("keyRing", id).insensitive["cardano"]).toEqual({
    version: 1,
    capability: "unsupported",
  });
});

test.each(["ledger", "keystone"])(
  "actual %s creation persists unsupported capability",
  async (type) => {
    const { vault, service } = await setup();
    const { PrivKeySecp256k1 } = require("@keplr-wallet/crypto");
    const pubkey = new PrivKeySecp256k1(
      Uint8Array.from({ length: 32 }, (_, i) => i + 1)
    )
      .getPubKey()
      .toBytes();
    const id =
      type === "ledger"
        ? await service.createLedgerKeyRing(
            pubkey,
            "Cosmos",
            hd,
            "public",
            password
          )
        : await service.createKeystoneKeyRing(
            {
              masterFingerprint: "00000001",
              device: "public-fixture",
              deviceId: "public-device",
              bip44Path: hd,
              keys: [
                {
                  path: "m/44'/118'/1'/0/0",
                  publicKey: Buffer.from(pubkey).toString("hex"),
                  chain: "COSMOS",
                  name: "public",
                },
              ],
            },
            "public",
            password
          );
    expect(vault.getVault("keyRing", id).insensitive["cardano"]).toEqual({
      version: 1,
      capability: "unsupported",
    });
    expect(service.cardano.capability(id)).toBe("unsupported");
  }
);

test("actual unlock route returns refreshed metadata without mnemonic", async () => {
  const { vault, service, mnemonicRing } = await setup();
  await vault.signUp(password);
  const data = await mnemonicRing.createKeyRingVault(mnemonic, hd);
  const id = await vault.addVault(
    "keyRing",
    { ...data.insensitive, keyRingType: "mnemonic", keyRingName: "public" },
    data.sensitive
  );
  await service.lockKeyRing();
  const { getHandler } = require("../build/keyring/handler");
  const { UnlockKeyRingMsg } = require("../build/keyring/messages");
  const response = await getHandler(service)(
    {},
    new UnlockKeyRingMsg(password)
  );
  expect(response.status).toBe("unlocked");
  expect(
    response.keyInfos.find((key) => key.id === id).insensitive.cardano
      .capability
  ).toBe("supported");
  expect(JSON.stringify(response)).not.toContain(mnemonic);
  expect(JSON.stringify(response)).not.toContain("masterSeedText");
});
