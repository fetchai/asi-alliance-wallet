/* Real built adapter -> real VaultService -> real SDK; only SDK scheduling is gated. */
const { webcrypto } = require("node:crypto");
const { createRequire } = require("node:module");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http"),
  https = require("node:https");
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const consumerRequire = createRequire(
  path.resolve(__dirname, "../package.json")
);
const cardano = consumerRequire("@keplr-wallet/cardano");
const { CardanoVaultAdapter } = require("../build/cardano");
const { VaultService } = require("../build/vault");
const { KeyRingMnemonicService } = require("../build/keyring-mnemonic/service");
const {
  KeyRingPrivateKeyService,
} = require("../build/keyring-private-key/service");
const { MemoryKVStore } = require("@keplr-wallet/common");
const { Hash } = require("@keplr-wallet/crypto");
const { InMemoryKeyAgent } = require("@cardano-sdk/key-management");
const { SodiumBip32Ed25519 } = require("@cardano-sdk/crypto");
const CSL = require("@emurgo/cardano-serialization-lib-nodejs");
const bip39 = require("bip39");
const mnemonic = "abandon ".repeat(23) + "art";
const password = "public-cardano-password";
const networks = ["mainnet", "preprod", "preview", "sanchonet"];
const registered = networks.map((n) => ({
  chainId: `cardano-${n}`,
  features: ["cardano"],
}));
const hd = (account) => ({ account, change: 0, addressIndex: 0 });
const defer = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
const turn = () => new Promise((resolve) => setImmediate(resolve));

// Independent CSL algorithm; never invokes the SDK or the tested adapter.
function oracle(account, network) {
  const root = CSL.Bip32PrivateKey.from_bip39_entropy(
    Buffer.from(bip39.mnemonicToEntropy(mnemonic), "hex"),
    Buffer.alloc(0)
  );
  const key = root
    .derive(0x80000000 + 1852)
    .derive(0x80000000 + 1815)
    .derive(0x80000000 + account);
  const payment = key.derive(0).derive(0).to_raw_key().to_public().hash();
  const stake = key.derive(2).derive(0).to_raw_key().to_public().hash();
  return CSL.BaseAddress.new(
    network === "mainnet" ? 1 : 0,
    CSL.StakeCredential.from_keyhash(payment),
    CSL.StakeCredential.from_keyhash(stake)
  )
    .to_address()
    .to_bech32();
}
async function setup(deadline = 10000) {
  const store = new MemoryKVStore("public-cardano-" + Math.random());
  const vault = new VaultService(store);
  await vault.init();
  await vault.signUp(password);
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const privateRing = new KeyRingPrivateKeyService(vault);
  const adapter = new CardanoVaultAdapter(
    vault,
    (id) => registered.find((chain) => chain.chainId === id),
    deadline
  );
  async function add(
    account = 0,
    words = mnemonic,
    type = "mnemonic",
    metadata = {}
  ) {
    const data =
      type === "mnemonic"
        ? await mnemonicRing.createKeyRingVault(words, hd(account))
        : type === "private-key"
        ? await privateRing.createKeyRingVault(
            Uint8Array.from({ length: 32 }, (_, i) => i + 1)
          )
        : { insensitive: { bip44Path: hd(account) }, sensitive: {} };
    return vault.addVault(
      "keyRing",
      {
        ...data.insensitive,
        keyRingType: type,
        keyRingName: `public-${account}`,
        ...metadata,
      },
      data.sensitive
    );
  }
  return { store, vault, adapter, add, mnemonicRing, privateRing };
}
function gateAddress() {
  const gate = defer(),
    entered = defer();
  const original = InMemoryKeyAgent.prototype.deriveAddress;
  const spy = jest
    .spyOn(InMemoryKeyAgent.prototype, "deriveAddress")
    .mockImplementation(async function (...args) {
      const actual = await original.apply(this, args);
      entered.resolve();
      await gate.promise;
      return actual;
    });
  return { gate, entered, spy };
}
afterEach(() => jest.restoreAllMocks());

test("public built resolver, declarations, real exports", () => {
  expect(consumerRequire.resolve("@keplr-wallet/cardano")).toBe(
    path.resolve(__dirname, "../../cardano/build/index.js")
  );
  expect(
    fs.existsSync(path.resolve(__dirname, "../../cardano/build/index.d.ts"))
  ).toBe(true);
  expect(cardano.CARDANO_PURPOSE).toBe(1852);
  expect(typeof cardano.CardanoKeyContext.derive).toBe("function");
  expect(typeof CardanoVaultAdapter).toBe("function");
});

test.each(
  [0, 1].flatMap((account) => networks.map((network) => [account, network]))
)("real vault SDK CSL account %s network %s", async (account, network) => {
  const { adapter, add } = await setup();
  const id = await add(account);
  const factory = jest.spyOn(InMemoryKeyAgent, "fromBip39MnemonicWords");
  const key = await adapter.getKey(`cardano-${network}`, id);
  expect(Buffer.from(key.address).toString()).toBe(oracle(account, network));
  expect(factory.mock.calls[0][0]).toMatchObject({
    accountIndex: account,
    purpose: 1852,
    chainId: {
      networkId: network === "mainnet" ? 1 : 0,
      networkMagic: {
        mainnet: 764824073,
        preprod: 1,
        preview: 2,
        sanchonet: 4,
      }[network],
    },
  });
  expect(await factory.mock.calls[0][0].getPassphrase()).toEqual(
    new Uint8Array()
  );
  expect(key).toMatchObject({
    algo: "cardano_address_only",
    pubKey: new Uint8Array(),
    isNanoLedger: false,
    isKeystone: false,
  });
});

test("historical K01 vectors independently agree with CSL", () => {
  const fixtures = require("./fixtures/cardano-csl.json");
  for (const fixture of fixtures.fixtures)
    expect(oracle(fixture.accountIndex, fixture.chainId.slice(8))).toBe(
      fixture.address
    );
});

test("unknown until unlock refresh, durable metadata preserves account and siblings", async () => {
  const { store, vault, adapter, add } = await setup();
  const id = await add(1, mnemonic, "mnemonic", { sibling: { value: 7 } });
  expect(adapter.capability(id)).toBe("unknown");
  await vault.lock();
  const restored = new VaultService(store);
  await restored.init();
  const next = new CardanoVaultAdapter(restored, (id) =>
    registered.find((c) => c.chainId === id)
  );
  expect(next.capability(id)).toBe("unknown");
  expect(() => next.getKey("cardano-mainnet", id)).toThrow(/unlock/);
  await restored.unlock(password);
  await next.refreshCapabilities();
  expect(next.capability(id)).toBe("supported");
  expect(restored.getVault("keyRing", id).insensitive).toMatchObject({
    bip44Path: hd(1),
    sibling: { value: 7 },
    cardano: { version: 1, capability: "supported", mnemonicLength: 24 },
  });
  await restored.lock();
  const restart = new VaultService(store);
  await restart.init();
  expect(
    restart.getVault("keyRing", id).insensitive["cardano"]["capability"]
  ).toBe("supported");
});

test.each([12, 15, 18, 21, 24])(
  "words %s capability and real secp signing",
  async (length) => {
    const { vault, adapter, add, mnemonicRing } = await setup();
    const words = bip39.entropyToMnemonic(Buffer.alloc((length / 3) * 4));
    const id = await add(1, words);
    await adapter.refreshCapabilities();
    expect(adapter.capability(id)).toBe(
      length === 24 ? "supported" : "unsupported"
    );
    if (length !== 24)
      expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/24-word/);
    const record = vault.getVault("keyRing", id);
    const digest = Hash.sha256(Buffer.from("public-secp-regression"));
    const signature = mnemonicRing.sign(record, 44, 118, digest, "noop");
    expect(
      mnemonicRing
        .getPubKey(record, 44, 118)
        .verifyDigest32(
          digest,
          Buffer.concat([Buffer.from(signature.r), Buffer.from(signature.s)])
        )
    ).toBe(true);
  }
);

test.each(["private-key", "ledger", "keystone"])(
  "%s unsupported",
  async (type) => {
    const { vault, adapter, add, privateRing } = await setup();
    const id = await add(0, mnemonic, type);
    await adapter.refreshCapabilities();
    expect(adapter.capability(id)).toBe("unsupported");
    expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/unsupported/);
    if (type === "private-key") {
      const digest = Hash.sha256(Buffer.from("public-private-key-secp"));
      const record = vault.getVault("keyRing", id);
      const sig = privateRing.sign(record, 44, 118, digest, "noop");
      expect(
        privateRing
          .getPubKey(record)
          .verifyDigest32(
            digest,
            Buffer.concat([Buffer.from(sig.r), Buffer.from(sig.s)])
          )
      ).toBe(true);
    }
  }
);

test("password independent addresses and stale cached session rejected", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add(1);
  const before = await adapter.getKey("cardano-mainnet", id);
  await vault.changeUserPassword(password, "public-new-cardano-password");
  const after = await adapter.getKey("cardano-mainnet", id);
  expect(after).toEqual(before);
  await vault.lock();
  expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/unlock/);
  await vault.unlock("public-new-cardano-password");
  expect(await adapter.getKey("cardano-mainnet", id)).toEqual(before);
});

test("exact registered Cardano chain validation and account bounds", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add();
  for (const chain of [
    "cosmoshub-4",
    "cardano-unknown",
    "cardano-preprod-1",
    "",
  ])
    expect(() => adapter.getKey(chain, id)).toThrow(/network_context/);
  const missing = new CardanoVaultAdapter(vault, () => undefined);
  expect(() => missing.getKey("cardano-mainnet", id)).toThrow(/unregistered/);
  const wrong = new CardanoVaultAdapter(vault, () => ({
    chainId: "cardano-mainnet",
    features: [],
  }));
  expect(() => wrong.getKey("cardano-mainnet", id)).toThrow(/unregistered/);
  await vault.patchInsensitiveToVault("keyRing", id, (data) => ({
    ...data,
    bip44Path: hd(0x80000000),
  }));
  expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/account/);
});

test("offline bulk multi-wallet network, no manager/provider/poller/network calls", async () => {
  const { vault, adapter, add } = await setup();
  const ids = [await add(0), await add(1)];
  const manager = jest
    .spyOn(cardano.CardanoWalletManager, "create")
    .mockImplementation(() => {
      throw Error("network forbidden");
    });
  const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(() => {
    throw Error("network forbidden");
  });
  const httpSpy = jest.spyOn(http, "request").mockImplementation(() => {
    throw Error("network forbidden");
  });
  const httpsSpy = jest.spyOn(https, "request").mockImplementation(() => {
    throw Error("network forbidden");
  });
  const poller = jest.spyOn(globalThis, "setInterval");
  const providers = consumerRequire(
    "@keplr-wallet/cardano/build/wallet/lib/providers"
  );
  const provider = jest.spyOn(providers, "createBlockfrostProviders");
  const derive = jest.spyOn(InMemoryKeyAgent.prototype, "deriveAddress");
  for (const network of networks) {
    const keys = await adapter.getKeys(`cardano-${network}`);
    expect(keys.map((k) => k.id)).toEqual(ids);
    keys.forEach((key, account) =>
      expect(Buffer.from(key.address).toString()).toBe(oracle(account, network))
    );
  }
  await vault.updatePersistenceSections((previous) => ({
    ...previous,
    selectedVaultId: ids[1],
  }));
  const key = await adapter.getKey("cardano-mainnet", ids[0]);
  key.address.fill(0); // Consumer mutation must not corrupt the cached address.
  expect(
    Buffer.from(
      (await adapter.getKey("cardano-mainnet", ids[0])).address
    ).toString()
  ).toBe(oracle(0, "mainnet"));
  expect(derive).toHaveBeenCalledTimes(8);
  for (const spy of [manager, provider, fetchSpy, httpSpy, httpsSpy, poller])
    expect(spy).not.toHaveBeenCalled();
});

test("deadline returns bulk failure, same flight until real SDK completion then cache", async () => {
  const { adapter, add } = await setup(50);
  const id = await add();
  const { gate, entered, spy } = gateAddress();
  const first = adapter.getKey("cardano-preprod", id);
  const failure = expect(first).rejects.toMatchObject({
    code: "cardano_key_context_timeout",
  });
  await entered.promise;
  await failure;
  expect(adapter.getKey("cardano-preprod", id)).toBe(first);
  expect((await adapter.getKeys("cardano-preprod"))[0]).toMatchObject({
    algo: "cardano_derivation_failed",
    address: new Uint8Array(),
  });
  expect(spy).toHaveBeenCalledTimes(1);
  gate.resolve();
  await first.completion;
  expect(
    Buffer.from(
      (await adapter.getKey("cardano-preprod", id)).address
    ).toString()
  ).toBe(oracle(0, "preprod"));
  expect(spy).toHaveBeenCalledTimes(1);
});

test("concurrent direct and bulk share real SDK flight", async () => {
  const { adapter, add } = await setup();
  const id = await add();
  const { gate, entered, spy } = gateAddress();
  const first = adapter.getKey("cardano-mainnet", id),
    second = adapter.getKey("cardano-mainnet", id);
  const bulk = adapter.getKeys("cardano-mainnet");
  expect(second).toBe(first);
  await entered.promise;
  gate.resolve();
  expect(await first).toEqual(await second);
  expect(await bulk).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
});

test.each(["lock", "delete", "password", "new-session"])(
  "late SDK %s rejects result/completion and never publishes",
  async (kind) => {
    const { vault, adapter, add } = await setup();
    const id = await add();
    await add(1); // Keep deletion from signing out the whole vault.
    const { gate, entered } = gateAddress();
    const flight = adapter.getKey("cardano-mainnet", id);
    const result = expect(flight).rejects.toThrow();
    const completion = expect(flight.completion).rejects.toThrow();
    await entered.promise;
    if (kind === "delete") await vault.removeVault("keyRing", id);
    else if (kind === "password")
      await vault.changeUserPassword(password, "public-new-password");
    else {
      await vault.lock();
      if (kind === "new-session") await vault.unlock(password);
    }
    gate.resolve();
    await result;
    await completion;
    if (kind === "delete")
      expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/exist/);
    else if (kind === "lock")
      expect(() => adapter.getKey("cardano-mainnet", id)).toThrow(/unlock/);
    else
      expect(
        Buffer.from(
          (await adapter.getKey("cardano-mainnet", id)).address
        ).toString()
      ).toBe(oracle(0, "mainnet"));
  }
);

test("rejection releases flight for fresh real SDK retry, retained cache survives delete", async () => {
  const { vault, adapter, add } = await setup();
  const firstId = await add(),
    secondId = await add(1);
  const retained = await adapter.getKey("cardano-mainnet", firstId);
  const { gate, entered, spy } = gateAddress();
  const flight = adapter.getKey("cardano-mainnet", secondId);
  const failed = expect(flight).rejects.toThrow();
  await entered.promise;
  gate.reject(Error("public scheduling failure"));
  await failed;
  await expect(flight.completion).rejects.toThrow();
  spy.mockRestore();
  expect(
    Buffer.from(
      (await adapter.getKey("cardano-mainnet", secondId)).address
    ).toString()
  ).toBe(oracle(1, "mainnet"));
  await vault.removeVault("keyRing", secondId);
  const derive = jest.spyOn(InMemoryKeyAgent.prototype, "deriveAddress");
  expect(await adapter.getKey("cardano-mainnet", firstId)).toEqual(retained);
  expect(derive).not.toHaveBeenCalled();
});

test("real Sodium initialization gate retains completion and retries after failure", async () => {
  const { adapter, add } = await setup(50);
  const id = await add();
  cardano.resetCardanoKeyContextProviderForTests();
  const gate = defer(),
    entered = defer();
  const original = SodiumBip32Ed25519.create;
  const spy = jest
    .spyOn(SodiumBip32Ed25519, "create")
    .mockImplementation(async () => {
      const provider = await original.call(SodiumBip32Ed25519);
      entered.resolve();
      await gate.promise;
      return provider;
    });
  const first = adapter.getKey("cardano-mainnet", id);
  const timedOut = expect(first).rejects.toMatchObject({
    code: "cardano_key_context_timeout",
  });
  await entered.promise;
  await timedOut;
  expect(adapter.getKey("cardano-mainnet", id)).toBe(first);
  gate.resolve();
  await first.completion;
  expect(spy).toHaveBeenCalledTimes(1);
});

test.each(["account", "cipher", "capability", "delete", "lock"])(
  "settled bulk row revoked by late %s change",
  async (kind) => {
    const { vault, adapter, add } = await setup();
    const first = await add(),
      second = await add(1);
    await adapter.getKey("cardano-mainnet", first); // First bulk row settles from cache.
    const { gate, entered } = gateAddress();
    const bulk = adapter.getKeys("cardano-mainnet");
    const failed = expect(bulk).rejects.toThrow();
    await entered.promise;
    if (kind === "lock") await vault.lock();
    else if (kind === "delete") await vault.removeVault("keyRing", first);
    else if (kind === "cipher")
      await vault.upsertSensitiveToVault("keyRing", first, {
        publicFixture: "changed",
      });
    else
      await vault.patchInsensitiveToVault("keyRing", first, (data) => ({
        ...data,
        ...(kind === "account"
          ? { bip44Path: hd(1) }
          : { cardano: { version: 1, capability: "unsupported" } }),
      }));
    gate.resolve();
    await failed;
    expect(vault.getVault("keyRing", second)).toBeDefined();
  }
);

test("cached microtask rejects lock before publication", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add();
  await adapter.getKey("cardano-mainnet", id);
  const cached = adapter.getKey("cardano-mainnet", id);
  const rejected = expect(cached).rejects.toThrow();
  await vault.lock();
  await rejected;
});

test("old completion cannot remove or overwrite new session replacement", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add();
  const original = InMemoryKeyAgent.prototype.deriveAddress;
  const firstGate = defer(),
    secondGate = defer(),
    firstEntered = defer(),
    secondEntered = defer();
  let count = 0;
  const spy = jest
    .spyOn(InMemoryKeyAgent.prototype, "deriveAddress")
    .mockImplementation(async function (...args) {
      const result = await original.apply(this, args);
      if (++count === 1) {
        firstEntered.resolve();
        await firstGate.promise;
      } else {
        secondEntered.resolve();
        await secondGate.promise;
      }
      return result;
    });
  const first = adapter.getKey("cardano-mainnet", id);
  const rejected = expect(first).rejects.toThrow();
  await firstEntered.promise;
  await vault.lock();
  await vault.unlock(password);
  const second = adapter.getKey("cardano-mainnet", id);
  await secondEntered.promise;
  firstGate.resolve();
  await rejected;
  await expect(first.completion).rejects.toThrow();
  expect(adapter.getKey("cardano-mainnet", id)).toBe(second);
  secondGate.resolve();
  await second;
  expect(await adapter.getKey("cardano-mainnet", id)).toEqual(await second);
  expect(spy).toHaveBeenCalledTimes(2);
});

test("capability publication rejected if lock precedes durable pointer", async () => {
  const { store, vault, adapter, add } = await setup();
  const id = await add();
  const { CANDIDATE_PREFIX } = require("../build/vault/persistence");
  const gate = defer(),
    entered = defer();
  const original = store.set.bind(store);
  const spy = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      await original(key, value);
      if (key.startsWith(CANDIDATE_PREFIX)) {
        entered.resolve();
        await gate.promise;
      }
    });
  const refresh = adapter.refreshCapabilities();
  const rejected = expect(refresh).rejects.toThrow(/revoked/);
  await entered.promise;
  const lock = vault.lock();
  gate.resolve();
  await rejected;
  await lock;
  expect(vault.getVault("keyRing", id).insensitive["cardano"]).toBeUndefined();
  spy.mockRestore();
});

test("no shipped preprod Blockfrost project id fallback", () => {
  const config = consumerRequire(
    "@keplr-wallet/cardano/build/adapters/env-adapter"
  );
  const names = ["BLOCKFROST_PROJECT_ID_PREPROD", "BLOCKFROST_API_KEY"];
  const prior = names.map((name) => process.env[name]);
  try {
    names.forEach((name) => delete process.env[name]);
    expect(config.getBlockfrostConfigs().preprod.projectId).toBe("");
  } finally {
    names.forEach((name, i) =>
      prior[i] === undefined
        ? delete process.env[name]
        : (process.env[name] = prior[i])
    );
  }
});

test("real key-agent creation deadline retains same flight until completion", async () => {
  const { adapter, add } = await setup(50);
  const id = await add();
  const original = InMemoryKeyAgent.fromBip39MnemonicWords;
  const gate = defer(),
    entered = defer();
  const spy = jest
    .spyOn(InMemoryKeyAgent, "fromBip39MnemonicWords")
    .mockImplementation(async function (...args) {
      const agent = await original.apply(this, args);
      entered.resolve();
      await gate.promise;
      return agent;
    });
  const first = adapter.getKey("cardano-mainnet", id);
  const timeout = expect(first).rejects.toMatchObject({
    code: "cardano_key_context_timeout",
  });
  await entered.promise;
  await timeout;
  expect(adapter.getKey("cardano-mainnet", id)).toBe(first);
  gate.resolve();
  await first.completion;
  expect(spy).toHaveBeenCalledTimes(1);
});

test("selection and rename during SDK flight preserve lawful nonselected offline lookup", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add(),
    other = await add(1);
  const { gate, entered, spy } = gateAddress();
  const flight = adapter.getKey("cardano-mainnet", id);
  await entered.promise;
  await vault.updatePersistenceSections((previous) => ({
    ...previous,
    selectedVaultId: other,
  }));
  await vault.patchInsensitiveToVault("keyRing", id, (data) => ({
    ...data,
    keyRingName: "renamed",
  }));
  gate.resolve();
  expect(Buffer.from((await flight).address).toString()).toBe(
    oracle(0, "mainnet")
  );
  expect(spy).toHaveBeenCalledTimes(1);
});

test("bulk response preserves per-chain name and unsupported failure markers", async () => {
  const { vault, adapter, add } = await setup();
  const id = await add(0, mnemonic, "mnemonic", {
    keyRingMeta: {
      nameByChain: JSON.stringify({ "cardano-mainnet": "chain-name" }),
    },
  });
  const unsupported = await add(0, mnemonic, "private-key");
  const keys = await adapter.getKeys("cardano-mainnet");
  expect(keys[0]).toMatchObject({
    id,
    name: "chain-name",
    algo: "cardano_address_only",
  });
  expect(keys[1]).toMatchObject({
    id: unsupported,
    algo: "cardano_derivation_failed",
    address: new Uint8Array(),
    pubKey: new Uint8Array(),
  });
  await vault.patchInsensitiveToVault("keyRing", id, (data) => ({
    ...data,
    keyRingMeta: { nameByChain: "malformed" },
  }));
  expect((await adapter.getKeys("cardano-mainnet"))[0].name).toBe("public-0");
});
