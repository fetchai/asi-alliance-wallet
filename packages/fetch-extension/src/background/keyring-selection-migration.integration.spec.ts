import { MemoryKVStore } from "@keplr-wallet/common";
import { webcrypto, scrypt as nodeScrypt } from "crypto";
import {
  VaultService,
  VaultRemovalCallbacksAfterCommitError,
  VaultOperationRevokedAfterCommitError,
} from "../../../background/src/vault";
import {
  ACTIVE_KEY,
  CANDIDATE_PREFIX,
  canonical,
} from "../../../background/src/vault/persistence";
import { readUpstreamSections } from "../../../background/src/vault/upstream";
import {
  TokenScanService,
  TokenScan,
} from "../../../background/src/token-scan";
import { ChainsService } from "../../../background/src/chains";
import { ChainsUIService } from "../../../background/src/chains-ui";
import { getHandler } from "../../../background/src/keyring/handler";
import { KeyRingService } from "../../../background/src/keyring/service";
import { KeyRingMnemonicService } from "../../../background/src/keyring-mnemonic";
import { KeyRingPrivateKeyService } from "../../../background/src/keyring-private-key";
import { KeyRingLedgerService } from "../../../background/src/keyring-ledger";
import { KeyRingKeystoneService } from "../../../background/src/keyring-keystone";
import {
  DeleteKeyRingMsg,
  NewMnemonicKeyMsg,
  SelectKeyRingMsg,
  CheckLegacyKeyRingPasswordMsg,
  ShowSensitiveLegacyKeyRingDataMsg,
} from "../../../background/src/keyring/messages";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { PubKeySecp256k1 } from "@keplr-wallet/crypto";
import fs from "fs";
import path from "path";
import { queuedScrypt } from "./scrypt-provider";
import { runScryptExclusive } from "./scrypt-queue";
import { SCRYPT_INACTIVITY_TIMEOUT_MS } from "./scrypt-queue";
import { Crypto as LegacyCrypto } from "../../../background/src/keyring/legacy/crypto";

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const password = "public-legacy-migration-password";
const mnemonic = "abandon ".repeat(11) + "about";
const hd = { account: 0, change: 0, addressIndex: 0 };
const commonCrypto = {
  scrypt: (
    text: string,
    params: { salt: string; dklen: number; n: number; r: number; p: number }
  ) =>
    new Promise<Uint8Array>((resolve, reject) =>
      nodeScrypt(
        text,
        Buffer.from(params.salt, "hex"),
        params.dklen,
        { N: params.n, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 },
        (error, key) => (error ? reject(error) : resolve(key))
      )
    ),
};
const chain = (id: string, alternative = false, features: string[] = []) => ({
  chainId: id + "-1",
  chainName: id,
  rpc: "https://public.invalid",
  rest: "https://public.invalid",
  bip44: { coinType: 118 },
  alternativeBIP44s: alternative ? [{ coinType: 330 }] : [],
  features,
  bech32Config: {
    bech32PrefixAccAddr: "cosmos",
    bech32PrefixAccPub: "cosmospub",
    bech32PrefixValAddr: "cosmosvaloper",
    bech32PrefixValPub: "cosmosvaloperpub",
    bech32PrefixConsAddr: "cosmosvalcons",
    bech32PrefixConsPub: "cosmosvalconspub",
  },
  currencies: [
    { coinDenom: "ATOM", coinMinimalDenom: "uatom", coinDecimals: 6 },
  ],
  feeCurrencies: [
    { coinDenom: "ATOM", coinMinimalDenom: "uatom", coinDecimals: 6 },
  ],
  stakeCurrency: {
    coinDenom: "ATOM",
    coinMinimalDenom: "uatom",
    coinDecimals: 6,
  },
});
class FaultStore extends MemoryKVStore {
  fault?: (edge: string, key: string) => void | Promise<void>;
  override async get<T = unknown>(key: string): Promise<T | undefined> {
    await this.fault?.("get", key);
    return super.get<T>(key);
  }
  override async set<T = unknown>(key: string, value: T | null): Promise<void> {
    await this.fault?.("before", key);
    await super.set(key, value);
    await this.fault?.("after", key);
  }
}
const released = (version: string) =>
  JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "../../../background/src/keyring/legacy/fixtures",
        version + ".json"
      ),
      "utf8"
    )
  );
async function setup(
  store = new FaultStore("vault"),
  legacy = new MemoryKVStore("keyring"),
  keyringStore = new MemoryKVStore("keyring-v2"),
  chainStore = new MemoryKVStore("chains-ui"),
  disabled: string[] = [],
  crypto = commonCrypto
) {
  const vault = new VaultService(store, () =>
    readUpstreamSections(keyringStore, chainStore, legacy, store)
  );
  await vault.init();
  const interaction = { dispatchEvent: jest.fn() },
    analytics = { logEvent: jest.fn() };
  const chains = new ChainsService(
    new MemoryKVStore("chains"),
    {
      kvStore: new MemoryKVStore("old-chains"),
      updaterKVStore: new MemoryKVStore("updater"),
    },
    [
      chain("cosmos", true),
      chain("disabled"),
      chain("evm", false, ["eth-address-gen", "eth-key-sign"]),
    ],
    [],
    { organizationName: "public", repoName: "public", branchName: "public" },
    analytics as any,
    interaction as any,
    undefined
  );
  const ui = new ChainsUIService(chainStore, chains, vault);
  const service = new KeyRingService(
    keyringStore,
    {
      kvStore: legacy,
      commonCrypto: crypto,
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => disabled,
    },
    { sendMessage: async () => undefined } as any,
    chains,
    ui,
    interaction as any,
    vault,
    analytics as any,
    {} as any,
    [
      new KeyRingMnemonicService(vault),
      new KeyRingPrivateKeyService(vault),
      new KeyRingLedgerService(),
      new KeyRingKeystoneService(),
    ]
  );
  await service.init();
  await ui.init();
  return {
    store,
    legacy,
    keyringStore,
    chainStore,
    vault,
    service,
    ui,
    interaction,
    chains,
    handler: getHandler(service),
  };
}
async function setupReleased(
  version = "v0.25.9",
  transform?: (value: any) => void
) {
  const fixture = released(version);
  transform?.(fixture);
  const legacy = new MemoryKVStore("keyring");
  await legacy.set("key-multi-store", fixture.wallets);
  await legacy.set("key-store", fixture.selected);
  return {
    fixture,
    legacy,
    ctx: await setup(undefined, legacy, undefined, undefined, fixture.disabled),
  };
}
async function reopen(
  ctx: Awaited<ReturnType<typeof setup>>,
  disabled: string[] = []
) {
  return setup(
    ctx.store,
    ctx.legacy,
    ctx.keyringStore,
    ctx.chainStore,
    disabled
  );
}
async function create(ctx: Awaited<ReturnType<typeof setup>>, name = "public") {
  return ctx.service.createMnemonicKeyRing(mnemonic, hd, name, password);
}
function faultOnce(
  store: FaultStore,
  wanted: string,
  mode: "reject" | "hold" = "reject"
) {
  let used = false,
    writtenCandidate = false,
    writtenPointer = false,
    release!: () => void,
    reached!: () => void;
  const hit = new Promise<void>((resolve) => (reached = resolve));
  store.fault = async (edge, key) => {
    if (edge === "after" && key.startsWith(CANDIDATE_PREFIX))
      writtenCandidate = true;
    if (edge === "after" && key === ACTIVE_KEY) writtenPointer = true;
    const target =
      key === ACTIVE_KEY
        ? "pointer"
        : key.startsWith(CANDIDATE_PREFIX)
        ? "candidate"
        : "";
    if (
      !used &&
      `${target}-${edge}` === wanted &&
      (edge !== "get" ||
        (target === "candidate" ? writtenCandidate : writtenPointer))
    ) {
      used = true;
      reached();
      if (mode === "hold")
        await new Promise<void>((resolve) => (release = resolve));
      else throw new Error("public injected fault");
    }
  };
  return { hit, release: () => release(), used: () => used };
}
for (const version of ["v0.25.9", "v0.26.0"])
  it(`${version} migration preserves all materials names paths selected coin overrides and disabled networks`, async () => {
    const { ctx, fixture } = await setupReleased(version);
    const original = canonical(await ctx.legacy.get("key-multi-store"));
    expect(ctx.service.keyRingStatus).toBe("locked");
    await ctx.service.unlockKeyRing(password);
    const vaults = ctx.service.getKeyRingVaults();
    expect(vaults).toHaveLength(5);
    expect(ctx.service.selectedVaultId).toBe(vaults[1].id);
    expect(
      ctx.service
        .getKeyInfos()
        .filter((info) => info.isSelected)
        .map((info) => info.id)
    ).toEqual([vaults[1].id]);
    expect(
      Object.keys(ctx.vault.persistenceSections.migration.mapping)
    ).toHaveLength(5);
    for (const [index, vault] of vaults.entries()) {
      expect(vault.insensitive["keyRingName"]).toBe(
        fixture.wallets[index].meta.name
      );
      expect(ctx.ui.enabledChainIdentifiersForVault(vault.id)).not.toContain(
        "disabled"
      );
      const pubKey = await ctx.service.getPubKey("cosmos-1", vault.id);
      expect(Buffer.from(pubKey.toBytes()).toString("hex")).toBe(
        fixture.expectations[index].cosmosPublicKey
      );
      expect(
        new Bech32Address(pubKey.getCosmosAddress()).toBech32("cosmos")
      ).toBe(
        new Bech32Address(
          new PubKeySecp256k1(
            Buffer.from(fixture.expectations[index].cosmosPublicKey, "hex")
          ).getCosmosAddress()
        ).toBech32("cosmos")
      );
      if (index < 2) {
        expect(vault.insensitive["bip44Path"]).toEqual(
          fixture.expectations[index].path
        );
        expect(ctx.vault.decrypt(vault.sensitive)["mnemonic"]).toBe(
          fixture.expectations[index].text
        );
        expect(vault.insensitive["keyRing-cosmos-coinType"]).toBe(
          fixture.expectations[index].coins.cosmos
        );
      } else if (index === 2)
        expect(ctx.vault.decrypt(vault.sensitive)["privateKey"]).toBe(
          fixture.expectations[index].text
        );
      else expect(ctx.vault.decrypt(vault.sensitive)).toEqual({});
    }
    expect(vaults[3].insensitive["Terra"]).toBeDefined();
    expect(vaults[3].insensitive["Ethereum"]).toBeDefined();
    expect(ctx.ui.enabledChainIdentifiersForVault(vaults[4].id)).not.toContain(
      "evm"
    );
    // Drain advisory public-key cache writes before starting a second instance in this same test process.
    await ctx.vault.updatePersistenceSections((previous) => previous);
    const cold = await reopen(ctx, fixture.disabled);
    await cold.service.unlockKeyRing(password);
    expect(cold.service.getKeyInfos().map((info) => info.id)).toEqual(
      vaults.map((v) => v.id)
    );
    expect(cold.service.selectedVaultId).toBe(vaults[1].id);
    expect(canonical(await ctx.legacy.get("key-multi-store"))).toBe(original);
  });
for (const edge of [
  "candidate-before",
  "candidate-after",
  "candidate-get",
  "pointer-before",
  "pointer-after",
  "pointer-get",
])
  it(`migration ${edge} fault has complete-or-empty oracle, retry has no duplication`, async () => {
    const { ctx, fixture } = await setupReleased();
    await ctx.vault.signUp(password);
    const before = ctx.vault.persistenceGeneration;
    const fault = faultOnce(ctx.store, edge);
    const error = await ctx.service.unlockKeyRing(password).then(
      () => null,
      (error) => error
    );
    expect(fault.used()).toBe(true);
    const committed = edge.startsWith("pointer") && edge !== "pointer-before";
    expect(error === null).toBe(committed);
    expect(ctx.service.getKeyInfos()).toHaveLength(committed ? 5 : 0);
    expect(ctx.vault.persistenceGeneration).toBe(before + (committed ? 1 : 0));
    ctx.store.fault = undefined;
    const cold = await reopen(ctx, fixture.disabled);
    await cold.service.unlockKeyRing(password);
    expect(cold.service.getKeyInfos()).toHaveLength(5);
    expect(
      new Set(cold.service.getKeyInfos().map((info) => info.id)).size
    ).toBe(5);
    expect(
      cold.service.getKeyInfos().filter((info) => info.isSelected)
    ).toHaveLength(1);
  });
for (const transform of [
  "unknown",
  "corrupt",
  "duplicate-selected",
  "torn-selected",
  "torn-array",
])
  it(`${transform} fails closed and preserves all source bytes`, async () => {
    const fixture = released("v0.25.9");
    if (transform === "unknown") fixture.wallets[4].type = "unknown";
    if (transform === "corrupt")
      fixture.wallets[4].crypto.mac = "00".repeat(32);
    if (transform === "duplicate-selected")
      fixture.wallets.push(fixture.wallets[1]);
    if (transform === "torn-selected") fixture.selected = fixture.wallets[0];
    if (transform === "torn-selected")
      fixture.selected = {
        ...fixture.selected,
        crypto: { ...fixture.selected.crypto, ciphertext: "00" },
      };
    if (transform === "torn-array")
      fixture.wallets = { unexpected: "upstream" };
    const legacy = new MemoryKVStore("keyring");
    await legacy.set("key-multi-store", fixture.wallets);
    await legacy.set("key-store", fixture.selected);
    const original = canonical(await legacy.get("key-multi-store"));
    await expect(
      (async () => {
        const ctx = await setup(undefined, legacy);
        await ctx.service.unlockKeyRing(password);
      })()
    ).rejects.toThrow();
    expect(canonical(await legacy.get("key-multi-store"))).toBe(original);
  });
it("missing/duplicate IDs preserve distinct source-index mappings and selected ciphertext", async () => {
  const { ctx } = await setupReleased("v0.26.0", (fixture) => {
    delete fixture.wallets[0].meta.__id__;
    fixture.wallets[1].meta.__id__ = "duplicate";
    fixture.wallets[2].meta.__id__ = "duplicate";
    fixture.selected = fixture.wallets[2];
  });
  await ctx.service.unlockKeyRing(password);
  expect(ctx.service.getKeyInfos()).toHaveLength(5);
  expect(ctx.service.selectedVaultId).toBe(ctx.service.getKeyInfos()[2].id);
  expect(
    Object.keys(ctx.vault.persistenceSections.migration.mapping).map(
      (key) => key.split("/")[2]
    )
  ).toEqual(["0", "1", "2", "3", "4"]);
});
it("boolean markers alone never skip an unmapped released wallet", async () => {
  const fixture = released("v0.25.9"),
    legacy = new MemoryKVStore("legacy"),
    keyring = new MemoryKVStore("keyring");
  await legacy.set("key-multi-store", fixture.wallets);
  await legacy.set("key-store", fixture.selected);
  await keyring.set("migration/v1", true);
  await keyring.set("migration/v1/keyStore/0", true);
  const ctx = await setup(
    undefined,
    legacy,
    keyring,
    undefined,
    fixture.disabled
  );
  await ctx.service.unlockKeyRing(password);
  expect(ctx.service.getKeyInfos()).toHaveLength(5);
  expect(await keyring.get("migration/v1")).toBe(true);
});
it("existing unmapped partial upstream migration fails closed, never associates arbitrary vaults", async () => {
  const ctx = await setup();
  await create(ctx);
  const fixture = released("v0.25.9");
  await ctx.legacy.set("key-multi-store", fixture.wallets);
  await ctx.legacy.set("key-store", fixture.selected);
  const ids = ctx.service.getKeyInfos().map((info) => info.id);
  await expect(reopen(ctx)).rejects.toThrow("partial migration");
  expect(ctx.service.getKeyInfos().map((info) => info.id)).toEqual(ids);
});
it("select handler waits for acknowledged generation and cold projection matches", async () => {
  const ctx = await setup(),
    a = await create(ctx, "A"),
    b = await create(ctx, "B");
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  let done = false;
  const selection = Promise.resolve(
    ctx.handler({} as any, new SelectKeyRingMsg(a))
  ).then((result) => {
    done = true;
    return result as any;
  });
  await fault.hit;
  expect(done).toBe(false);
  expect(ctx.service.selectedVaultId).toBe(b);
  expect(ctx.service.getKeyInfos().find((info) => info.isSelected)!.id).toBe(b);
  fault.release();
  const reply = await selection;
  expect(reply.keyInfos.find((info: any) => info.isSelected).id).toBe(a);
  ctx.store.fault = undefined;
  const cold = await reopen(ctx);
  expect(cold.service.selectedVaultId).toBe(a);
});
it("failed select keeps committed selection and FIFO continues through A B A", async () => {
  const ctx = await setup(),
    a = await create(ctx, "A"),
    b = await create(ctx, "B");
  faultOnce(ctx.store, "pointer-before");
  const operations = [
    ctx.service.selectKeyRing(a),
    ctx.service.selectKeyRing(b),
    ctx.service.selectKeyRing(a),
  ];
  const results = await Promise.allSettled(operations);
  expect(results.map((result) => result.status)).toEqual([
    "rejected",
    "fulfilled",
    "fulfilled",
  ]);
  expect(ctx.service.selectedVaultId).toBe(a);
  expect((await reopen(ctx)).service.selectedVaultId).toBe(a);
});
it("all four create types use same committed selection path and last delete clears dependent secrets", async () => {
  const ctx = await setup();
  const a = await create(ctx);
  const privateKey = await ctx.service.createPrivateKeyKeyRing(
    Buffer.from("01".padStart(64, "0"), "hex"),
    {},
    "private"
  );
  const pub = Buffer.from(
    new PubKeySecp256k1(
      Buffer.from(
        "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
        "hex"
      )
    ).toBytes()
  );
  const ledger = await ctx.service.createLedgerKeyRing(
    pub,
    "Cosmos",
    hd,
    "ledger"
  );
  const keystone = await ctx.service.createKeystoneKeyRing(
    {
      masterFingerprint: "12345678",
      device: "public",
      deviceId: "public",
      bip44Path: hd,
      keys: [
        {
          path: "m/44'/118'/0'/0/0",
          publicKey: pub.toString("hex"),
          chain: "cosmos",
          name: "public",
        },
      ],
    } as any,
    "keystone"
  );
  expect(ctx.service.selectedVaultId).toBe(keystone);
  expect((await reopen(ctx)).service.selectedVaultId).toBe(keystone);
  const credential = await ctx.vault.addVault(
    "credential",
    {},
    { projectId: "public synthetic credential" }
  );
  await ctx.service.deleteKeyRing(privateKey, password);
  expect(ctx.vault.getVault("credential", credential)).toBeDefined();
  await ctx.service.deleteKeyRing(ledger, password);
  await ctx.service.deleteKeyRing(keystone, password);
  expect(ctx.service.selectedVaultId).toBe(a);
  await ctx.service.deleteKeyRing(a, password);
  const cold = await reopen(ctx);
  expect(cold.service.keyRingStatus).toBe("empty");
  expect(cold.vault.isSignedUp).toBe(false);
  expect(cold.vault.getVaults("credential")).toHaveLength(0);
});
it("selected delete handler holds publication until removal + fallback + enabled cleanup commit", async () => {
  const ctx = await setup(),
    a = await create(ctx, "A"),
    b = await create(ctx, "B");
  await ctx.ui.enableChain(b, "cosmos-1");
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  let done = false;
  const deletion = Promise.resolve(
    ctx.handler({} as any, new DeleteKeyRingMsg(b, password))
  ).then((result) => {
    done = true;
    return result as any;
  });
  await fault.hit;
  expect(done).toBe(false);
  expect(ctx.service.getKeyInfos()).toHaveLength(2);
  expect(ctx.service.selectedVaultId).toBe(b);
  fault.release();
  await deletion;
  expect(ctx.service.selectedVaultId).toBe(a);
  expect(ctx.vault.persistenceSections.enabledChains[b]).toBeUndefined();
});
it("committed callback failure publishes actual deletion and is never replayed", async () => {
  const ctx = await setup(),
    a = await create(ctx),
    b = await create(ctx);
  const callback = jest.fn(() => {
    throw new Error("public callback failure");
  });
  ctx.vault.addVaultRemovedHandler(callback);
  const error = await ctx.service.deleteKeyRing(b, password).then(
    () => null,
    (error) => error
  );
  expect(error).toBeInstanceOf(VaultRemovalCallbacksAfterCommitError);
  expect(error.committed).toBe(true);
  expect(error.generation).toBe(ctx.vault.persistenceGeneration);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(ctx.service.selectedVaultId).toBe(a);
  expect((await reopen(ctx)).service.selectedVaultId).toBe(a);
});
it("lock after committed selection returns typed committed result, retains durable selection", async () => {
  const ctx = await setup(),
    a = await create(ctx),
    b = await create(ctx);
  const fault = faultOnce(ctx.store, "pointer-after", "hold");
  const selecting = ctx.service.selectKeyRing(a);
  await fault.hit;
  const lock = ctx.vault.lock();
  fault.release();
  const error = await selecting.then(
    () => null,
    (error) => error
  );
  await lock;
  expect(error).toBeInstanceOf(VaultOperationRevokedAfterCommitError);
  expect(error.committed).toBe(true);
  expect(ctx.service.selectedVaultId).toBe(a);
  expect(b).not.toBe(a);
  expect((await reopen(ctx)).service.selectedVaultId).toBe(a);
});
it("enabled changes are FIFO and router exposes acknowledged map; no independent key writes", async () => {
  const ctx = await setup(),
    id = await create(ctx);
  await ctx.ui.disableChain(id, "disabled-1");
  await Promise.all([
    ctx.ui.enableChain(id, "cosmos-1"),
    ctx.ui.enableChain(id, "evm-1"),
  ]);
  const cold = await reopen(ctx);
  expect(cold.ui.enabledChainIdentifiersForVault(id)).toEqual(
    expect.arrayContaining(["cosmos", "evm"])
  );
  expect(cold.ui.enabledChainIdentifiersForVault(id)).not.toContain("disabled");
  expect(await ctx.chainStore.get("enabledChainIdentifiesMap")).toBeUndefined();
  expect(await ctx.keyringStore.get("selectedVaultId")).toBeUndefined();
});
it("genuinely empty profile and null selected existing vault have consistent getter/keyInfos fallback", async () => {
  const ctx = await setup();
  expect(ctx.service.keyRingStatus).toBe("empty");
  const id = await create(ctx);
  await ctx.vault.updatePersistenceSections((previous) => ({
    ...previous,
    selectedVaultId: null,
  }));
  const cold = await reopen(ctx);
  expect(cold.service.selectedVaultId).toBe(id);
  expect(
    cold.service
      .getKeyInfos()
      .filter((info) => info.isSelected)
      .map((info) => info.id)
  ).toEqual([id]);
});
it("clearAll preserves tombstone across stale released bytes and removes credentials", async () => {
  const { ctx } = await setupReleased();
  await ctx.service.unlockKeyRing(password);
  await ctx.vault.addVault("credential", {}, { projectId: "public" });
  await ctx.vault.clearAll(password);
  const cold = await reopen(ctx);
  expect(cold.service.keyRingStatus).toBe("empty");
  expect(cold.service.needMigration).toBe(false);
  expect(cold.vault.getVaults("credential")).toEqual([]);
});

it("create handler cannot reply before atomic wallet plus selection commit", async () => {
  const ctx = await setup();
  await ctx.vault.signUp(password);
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  let done = false;
  const creation = Promise.resolve(
    ctx.handler(
      {} as any,
      new NewMnemonicKeyMsg(mnemonic, hd, "public", password)
    )
  ).then((result) => {
    done = true;
    return result as any;
  });
  await fault.hit;
  expect(done).toBe(false);
  expect(ctx.service.getKeyInfos()).toHaveLength(0);
  fault.release();
  const reply = await creation;
  expect(reply.keyInfos.find((info: any) => info.isSelected).id).toBe(
    reply.vaultId
  );
  ctx.store.fault = undefined;
  expect((await reopen(ctx)).service.selectedVaultId).toBe(reply.vaultId);
});
it("lock after migration commit reports known generation and repeated unlock never reimports", async () => {
  const { ctx, fixture } = await setupReleased();
  await ctx.vault.signUp(password);
  const fault = faultOnce(ctx.store, "pointer-after", "hold");
  const migrating = ctx.service.unlockKeyRing(password);
  await fault.hit;
  const lock = ctx.vault.lock();
  fault.release();
  const error = await migrating.then(
    () => null,
    (error) => error
  );
  await lock;
  expect(error).toBeInstanceOf(VaultOperationRevokedAfterCommitError);
  expect(error.committed).toBe(true);
  expect(ctx.service.needMigration).toBe(false);
  const ids = ctx.service.getKeyInfos().map((info) => info.id);
  ctx.store.fault = undefined;
  await ctx.service.unlockKeyRing(password);
  expect(ctx.service.getKeyInfos().map((info) => info.id)).toEqual(ids);
  const cold = await reopen(ctx, fixture.disabled);
  await cold.service.unlockKeyRing(password);
  expect(cold.service.getKeyInfos().map((info) => info.id)).toEqual(ids);
});
for (const edge of [
  "candidate-before",
  "candidate-after",
  "candidate-get",
  "pointer-before",
  "pointer-after",
  "pointer-get",
])
  it(`first unsigned migration signup ${edge} retains retryable coherent state`, async () => {
    const { ctx, fixture } = await setupReleased();
    const fault = faultOnce(ctx.store, edge);
    const error = await ctx.service.unlockKeyRing(password).then(
      () => null,
      (error) => error
    );
    expect(fault.used()).toBe(true);
    const committed = edge === "pointer-after" || edge === "pointer-get";
    expect(error === null).toBe(committed);
    expect(ctx.service.getKeyInfos()).toHaveLength(committed ? 5 : 0);
    ctx.store.fault = undefined;
    const cold = await reopen(ctx, fixture.disabled);
    await cold.service.unlockKeyRing(password);
    expect(cold.service.getKeyInfos()).toHaveLength(5);
  });
it("identity hooks explicitly observe A B A and failed attempts, disposer stops later notifications", async () => {
  const ctx = await setup(),
    a = await create(ctx),
    b = await create(ctx);
  const events: { phase: string; revision: number }[] = [];
  const dispose = ctx.service.addIdentityTransitionHandler((event) => {
    events.push(event);
  });
  await Promise.all([
    ctx.service.selectKeyRing(a),
    ctx.service.selectKeyRing(b),
    ctx.service.selectKeyRing(a),
  ]);
  expect(events.map((event) => event.phase)).toEqual([
    "begin",
    "committed",
    "begin",
    "committed",
    "begin",
    "committed",
  ]);
  expect(new Set(events.map((event) => event.revision)).size).toBe(3);
  faultOnce(ctx.store, "pointer-before");
  await expect(ctx.service.selectKeyRing(b)).rejects.toThrow();
  expect(events.slice(-2).map((event) => event.phase)).toEqual([
    "begin",
    "failed",
  ]);
  const length = events.length;
  dispose();
  ctx.store.fault = undefined;
  await ctx.service.selectKeyRing(b);
  expect(events).toHaveLength(length);
});
it("actual mnemonic signing enables only after acknowledged generation", async () => {
  const ctx = await setup(),
    id = await create(ctx);
  await ctx.ui.disableChain(id, "cosmos-1");
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  let done = false;
  const signing = ctx.service
    .sign("cosmos-1", id, new Uint8Array([1, 2, 3]), "sha256")
    .then((result) => {
      done = true;
      return result;
    });
  await fault.hit;
  expect(done).toBe(false);
  expect(ctx.ui.isEnabled(id, "cosmos-1")).toBe(false);
  fault.release();
  const result = await signing;
  expect(result.r).toHaveLength(32);
  expect(ctx.ui.isEnabled(id, "cosmos-1")).toBe(true);
});

it("token scan suggested-chain continuation waits for enabled commit before foreground notification", async () => {
  const ctx = await setup(),
    id = await create(ctx);
  await ctx.ui.disableChain(id, "cosmos-1");
  class SyntheticScanTransport extends TokenScanService {
    protected override calculateTokenScan(
      _vaultId: string,
      chainId: string
    ): Promise<TokenScan> {
      return Promise.resolve({
        chainId,
        infos: [
          {
            coinType: 118,
            assets: [{ coinMinimalDenom: "uatom", amount: "1" }],
          },
        ],
      });
    }
  }
  const requester = { sendMessage: jest.fn(async () => undefined) };
  const scanner = new SyntheticScanTransport(
    new MemoryKVStore("scan"),
    requester as any,
    ctx.chains,
    ctx.ui,
    ctx.vault,
    ctx.service,
    {} as any,
    {} as any,
    {} as any
  );
  await scanner.init();
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  await ctx.chains.addSuggestedChainInfo(chain("suggested") as any);
  await fault.hit;
  expect(requester.sendMessage).not.toHaveBeenCalled();
  expect(ctx.ui.isEnabled(id, "suggested-1")).toBe(false);
  const notified = new Promise<void>((resolve) =>
    requester.sendMessage.mockImplementation(async () => {
      resolve();
      return undefined;
    })
  );
  fault.release();
  await notified;
  expect(ctx.ui.isEnabled(id, "suggested-1")).toBe(true);
});
it("enabled listener failure preserves original typed committed revocation", async () => {
  const ctx = await setup(),
    id = await create(ctx);
  const listener = jest.fn(() => {
    throw new Error("public listener failure");
  });
  ctx.ui.addChainUIEnabledChangedHandler(listener);
  const fault = faultOnce(ctx.store, "pointer-after", "hold");
  const ownGeneration = ctx.vault.persistenceGeneration + 1;
  const changing = ctx.ui.disableChain(id, "cosmos-1");
  await fault.hit;
  const lock = ctx.vault.lock();
  fault.release();
  const error = await changing.then(
    () => null,
    (error) => error
  );
  await lock;
  expect(error).toBeInstanceOf(VaultOperationRevokedAfterCommitError);
  expect(error.committed).toBe(true);
  expect(error.generation).toBe(ownGeneration);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(ctx.ui.isEnabled(id, "cosmos-1")).toBe(false);
});
it("unrelated earlier commit cannot turn a failed enabled command into a notification", async () => {
  const ctx = await setup(),
    a = await create(ctx),
    b = await create(ctx);
  const listener = jest.fn();
  ctx.ui.addChainUIEnabledChangedHandler(listener);
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  const select = ctx.service.selectKeyRing(a);
  await fault.hit;
  const changing = ctx.ui.disableChain("missing-wallet", "cosmos-1");
  fault.release();
  await select;
  await expect(changing).rejects.toThrow("Vault is null");
  expect(ctx.service.selectedVaultId).toBe(a);
  expect(b).not.toBe(a);
  expect(listener).not.toHaveBeenCalled();
});
it("create queued during selected deletion uses latest remaining records and atomic enabled defaults", async () => {
  const ctx = await setup(),
    a = await create(ctx, "A"),
    b = await create(ctx, "B");
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  const deleting = ctx.service.deleteKeyRing(b, password);
  await fault.hit;
  const creating = create(ctx, "C");
  fault.release();
  await deleting;
  const c = await creating;
  expect(ctx.service.getKeyInfos().map((x) => x.id)).toEqual([a, c]);
  expect(ctx.service.selectedVaultId).toBe(c);
  expect(ctx.vault.persistenceSections.enabledChains[c]).toEqual([
    "cosmos",
    "disabled",
    "evm",
  ]);
  expect(ctx.vault.persistenceSections.enabledChains[b]).toBeUndefined();
  expect(
    (await reopen(ctx)).service.getKeyInfos().find((x) => x.isSelected)?.id
  ).toBe(c);
});
it("last deletion revokes a queued creation and next fresh signup cannot resurrect old records", async () => {
  const ctx = await setup(),
    a = await create(ctx);
  const fault = faultOnce(ctx.store, "candidate-before", "hold");
  const deleting = ctx.service.deleteKeyRing(a, password);
  await fault.hit;
  const creating = create(ctx, "C");
  const result = creating.then(
    () => null,
    (error) => error
  );
  fault.release();
  await deleting;
  expect(await result).toBeInstanceOf(Error);
  expect(ctx.service.getKeyInfos()).toEqual([]);
  expect(ctx.vault.isSignedUp).toBe(false);
  const fresh = await create(ctx, "fresh");
  expect(fresh).not.toBe(a);
  expect((await reopen(ctx)).service.getKeyInfos().map((x) => x.id)).toEqual([
    fresh,
  ]);
});
it("existing v0.27.0 vault with all four key types preserves IDs names metadata material selected enabled and raw originals", async () => {
  const fixture = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "../../../background/src/keyring/legacy/fixtures/upstream-v0.27.0.json"
      ),
      "utf8"
    )
  );
  const store = new FaultStore("vault"),
    keyringStore = new MemoryKVStore("keyring-v2"),
    chainStore = new MemoryKVStore("chains-ui");
  for (const [key, value] of Object.entries(fixture.values))
    await store.set(key, value);
  await keyringStore.set("selectedVaultId", fixture.selectedVaultId);
  await chainStore.set("enabledChainIdentifiesMap", fixture.enabledChains);
  const ctx = await setup(store, undefined, keyringStore, chainStore);
  await ctx.service.unlockKeyRing(password);
  const infos = ctx.service.getKeyInfos();
  expect(infos.map((x) => x.id)).toEqual(fixture.ids);
  expect(infos.map((x) => x.type)).toEqual([
    "mnemonic",
    "ledger",
    "private-key",
    "keystone",
  ]);
  expect(infos.map((x) => x.name)).toEqual([
    "U mnemonic",
    "U ledger",
    "U private",
    "U keystone",
  ]);
  expect(ctx.service.selectedVaultId).toBe(fixture.selectedVaultId);
  expect(
    ctx.ui.enabledChainIdentifiersForVault(fixture.selectedVaultId)
  ).toEqual([]);
  const mnemonicVault = ctx.vault.getVault("keyRing", fixture.ids[0])!;
  expect(mnemonicVault.insensitive["bip44Path"]).toEqual({
    account: 2,
    change: 0,
    addressIndex: 0,
  });
  expect(mnemonicVault.insensitive["keyRing-cosmos-coinType"]).toBe(330);
  expect(ctx.vault.decrypt(mnemonicVault.sensitive)["mnemonic"]).toBe(
    "abandon ".repeat(23) + "art"
  );
  const privateVault = ctx.vault.getVault("keyRing", fixture.ids[2])!;
  expect(ctx.vault.decrypt(privateVault.sensitive)["privateKey"]).toBe(
    "01".padStart(64, "0")
  );
  expect(
    Buffer.from(
      (await ctx.service.getPubKey("cosmos-1", fixture.ids[2])).toBytes()
    ).toString("hex")
  ).toBe("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
  await ctx.vault.updatePersistenceSections((previous) => previous);
  const cold = await reopen(ctx);
  expect(cold.service.selectedVaultId).toBe(fixture.selectedVaultId);
  for (const [key, value] of Object.entries(fixture.values))
    expect(canonical(await store.get(key))).toBe(canonical(value));
});
it("released override for an absent network remains available after migration", async () => {
  const { ctx } = await setupReleased("v0.26.0", (fixture) => {
    fixture.wallets[0].coinTypeForChain.future = 330;
  });
  await ctx.service.unlockKeyRing(password);
  expect(
    ctx.service.getKeyRingVaults()[0].insensitive["keyRing-future-coinType"]
  ).toBe(330);
});
for (const invalid of ["name", "coin"])
  it(`invalid released ${invalid} metadata fails before signup and retains source`, async () => {
    const fixture = released("v0.25.9");
    if (invalid === "name") fixture.wallets[0].meta.name = { torn: true };
    else fixture.wallets[0].coinTypeForChain.future = -1;
    const legacy = new MemoryKVStore("legacy");
    await legacy.set("key-multi-store", fixture.wallets);
    await legacy.set("key-store", fixture.selected);
    const original = canonical(fixture.wallets);
    await expect(setup(undefined, legacy)).rejects.toThrow(
      "Malformed upstream"
    );
    expect(canonical(await legacy.get("key-multi-store"))).toBe(original);
  });

// The held predecessor delays a real production derivation, not a mocked decrypt.
async function setupQueuedReleased() {
  const fixture = released("v0.25.9");
  // The released first entry is PBKDF2; swap it with the real scrypt entry so
  // standalone check/export exercise the same actual queue as migration.
  [fixture.wallets[0], fixture.wallets[2]] = [
    fixture.wallets[2],
    fixture.wallets[0],
  ];
  [fixture.expectations[0], fixture.expectations[2]] = [
    fixture.expectations[2],
    fixture.expectations[0],
  ];
  const legacy = new FaultStore("queued-legacy");
  await legacy.set("key-multi-store", fixture.wallets);
  await legacy.set("key-store", fixture.selected);
  let requested!: () => void;
  let enqueued = new Promise<void>((resolve) => (requested = resolve));
  const crypto = {
    scrypt: (text: string, params: Parameters<typeof queuedScrypt>[1]) => {
      requested();
      return queuedScrypt(text, params);
    },
  };
  const ctx = await setup(
    undefined,
    legacy,
    undefined,
    undefined,
    fixture.disabled,
    crypto
  );
  return {
    ctx,
    fixture,
    legacy,
    hold() {
      enqueued = new Promise<void>((resolve) => (requested = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const predecessor = runScryptExclusive(async () => {
        await gate;
      });
      // Cleanup still awaits this exact outcome; handle early watchdog rejection.
      void predecessor.catch(() => undefined);
      return { enqueued, release: () => release(), predecessor };
    },
  };
}

it("held successful legacy migration cannot signup after lock", async () => {
  const { ctx, fixture, hold } = await setupQueuedReleased();
  const source = canonical(await ctx.legacy.get("key-multi-store"));
  const gate = hold();
  const migration = ctx.service.unlockKeyRing(password).then(
    () => null,
    (error) => error
  );
  try {
    await bounded(
      Promise.race([
        gate.enqueued,
        migration.then(() => {
          throw new Error("Migration completed before enqueue");
        }),
      ]),
      "migration enqueue"
    );
    await ctx.service.lockKeyRing();
    gate.release();
    const error = await bounded(migration, "migration completion");
    expect(error).toBeInstanceOf(Error);
    expect(ctx.vault.isLocked).toBe(true);
    expect(ctx.vault.isSignedUp).toBe(false);
    expect(ctx.service.getKeyInfos()).toHaveLength(0);
    expect(ctx.vault.persistenceSections.migration.mapping).toEqual({});
    expect(ctx.vault.persistenceSections.migration.complete).toBe(false);
    expect(ctx.vault.persistenceSections.selectedVaultId).toBeNull();
    expect(ctx.service.isMigrating).toBe(false);
    expect(ctx.interaction.dispatchEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      "keystore-changed",
      expect.anything()
    );
    expect(canonical(await ctx.legacy.get("key-multi-store"))).toBe(source);
  } finally {
    gate.release();
    await gate.predecessor;
    await migration;
  }
  await ctx.service.unlockKeyRing(password);
  expect(ctx.service.getKeyInfos()).toHaveLength(fixture.wallets.length);
  const cold = await reopen(ctx, fixture.disabled);
  await cold.service.unlockKeyRing(password);
  expect(cold.service.getKeyInfos().map((info) => info.id)).toEqual(
    ctx.service.getKeyInfos().map((info) => info.id)
  );
}, 60_000);

async function heldOutcome<T>(
  subject: Awaited<ReturnType<typeof setupQueuedReleased>>,
  operation: () => Promise<T>,
  drift: () => Promise<void>
): Promise<{ value?: T; error?: unknown }> {
  const gate = subject.hold();
  const pending = operation().then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  try {
    await bounded(
      Promise.race([
        gate.enqueued,
        pending.then(() => {
          throw new Error("Producer completed before enqueue");
        }),
        gate.predecessor.then(() => {
          throw new Error("Predecessor completed before enqueue");
        }),
      ]),
      "producer enqueue"
    );
    await bounded(drift(), "test drift");
    gate.release();
    return await bounded(pending, "producer completion");
  } finally {
    gate.release();
    await gate.predecessor;
    await pending;
  }
}

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Test deadline: " + label)),
          15_000
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function expectUnmigrated(
  ctx: Awaited<ReturnType<typeof setup>>,
  signedUp: boolean
) {
  expect(ctx.vault.isLocked).toBe(true);
  expect(ctx.vault.isSignedUp).toBe(signedUp);
  expect(ctx.service.isMigrating).toBe(false);
  expect(ctx.service.needMigration).toBe(true);
  expect(ctx.service.getKeyInfos()).toHaveLength(0);
  expect(ctx.vault.persistenceSections.migration).toEqual({
    version: 1,
    complete: false,
    mapping: {},
  });
  expect(ctx.vault.persistenceSections.selectedVaultId).toBeNull();
  expect(ctx.vault.persistenceSections.enabledChains).toEqual({});
}

it.each(["lock", "ABA"] as const)(
  "signed-up locked migration rejects held derivation after %s",
  async (mode) => {
    const subject = await setupQueuedReleased();
    const { ctx } = subject;
    await ctx.vault.signUp(password);
    await ctx.vault.lock();
    let epoch = 0;
    let generation = 0;
    const result = await heldOutcome(
      subject,
      () => ctx.service.unlockKeyRing(password),
      async () => {
        await ctx.service.lockKeyRing();
        if (mode === "ABA") {
          await ctx.vault.unlock(password);
          await ctx.vault.lock();
        }
        epoch = ctx.vault.vaultSessionEpoch;
        generation = ctx.vault.persistenceGeneration;
      }
    );
    expect(result.error).toBeInstanceOf(Error);
    expectUnmigrated(ctx, true);
    expect(ctx.vault.vaultSessionEpoch).toBe(epoch);
    expect(ctx.vault.persistenceGeneration).toBe(generation);
    // A fresh password-authenticated request may lawfully unlock and migrate;
    // its own epoch transition must not be mistaken for stale continuation.
    await ctx.service.unlockKeyRing(password);
    expect(ctx.vault.isLocked).toBe(false);
    expect(ctx.service.needMigration).toBe(false);
  },
  60_000
);

it.each(["lock", "ABA"] as const)(
  "actual check handler cannot start lock-page migration after %s",
  async (mode) => {
    const subject = await setupQueuedReleased();
    const { ctx } = subject;
    if (mode === "ABA") await ctx.vault.signUp(password);
    let nextRequest = false;
    const result = await heldOutcome(
      subject,
      async () => {
        await ctx.handler(
          {} as any,
          new CheckLegacyKeyRingPasswordMsg(password)
        );
        nextRequest = true;
        await ctx.service.unlockKeyRing(password);
      },
      async () => {
        await ctx.service.lockKeyRing();
        if (mode === "ABA") {
          await ctx.vault.unlock(password);
          await ctx.vault.lock();
        }
      }
    );
    expect(result.error).toBeInstanceOf(Error);
    expect(nextRequest).toBe(false);
    expectUnmigrated(ctx, mode === "ABA");
  },
  60_000
);

it("lawful check and explicit-ID export work and wipe actual plaintext buffers", async () => {
  const { ctx, fixture } = await setupQueuedReleased();
  const original = LegacyCrypto.decrypt;
  const plaintexts: Uint8Array[] = [];
  const spy = jest
    .spyOn(LegacyCrypto, "decrypt")
    .mockImplementation(async (...args) => {
      const plaintext = await original(...args);
      plaintexts.push(plaintext);
      return plaintext;
    });
  try {
    await expect(
      ctx.handler({} as any, new CheckLegacyKeyRingPasswordMsg(password))
    ).resolves.toBeUndefined();
    await expect(
      ctx.handler({} as any, new CheckLegacyKeyRingPasswordMsg("wrong"))
    ).rejects.toThrow();
    const reply = await ctx.handler(
      {} as any,
      new ShowSensitiveLegacyKeyRingDataMsg(
        fixture.wallets[0].meta.__id__,
        password
      )
    );
    expect(reply).toBe(fixture.expectations[0].text);
    expect(plaintexts).toHaveLength(2);
    for (const bytes of plaintexts)
      expect(Array.from(bytes).every((v) => v === 0)).toBe(true);
    expectUnmigrated(ctx, false);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

it.each(["lock", "source-ID"] as const)(
  "actual export handler discards correct held plaintext on %s",
  async (mode) => {
    const subject = await setupQueuedReleased();
    const { ctx, fixture } = subject;
    const original = LegacyCrypto.decrypt;
    let decrypted: Uint8Array | undefined;
    const spy = jest
      .spyOn(LegacyCrypto, "decrypt")
      .mockImplementation(async (...args) => {
        decrypted = await original(...args);
        return decrypted;
      });
    try {
      const result = await heldOutcome(
        subject,
        () =>
          ctx.handler(
            {} as any,
            new ShowSensitiveLegacyKeyRingDataMsg(
              fixture.wallets[0].meta.__id__,
              password
            )
          ),
        async () => {
          if (mode === "lock") await ctx.service.lockKeyRing();
          else {
            const replacement = JSON.parse(canonical(fixture.wallets));
            replacement[0].meta.__id__ = "replacement";
            await ctx.legacy.set("key-multi-store", replacement);
          }
        }
      );
      expect(result.error).toBeInstanceOf(Error);
      expect(result.value).toBeUndefined();
      expect(decrypted).toBeDefined();
      expect(Array.from(decrypted ?? []).every((v) => v === 0)).toBe(true);
      expectUnmigrated(ctx, false);
    } finally {
      spy.mockRestore();
    }
  },
  60_000
);

it("export binds requested legacy ID and rejects intervening published identity", async () => {
  const subject = await setupQueuedReleased();
  const { ctx, fixture } = subject;
  await ctx.service.unlockKeyRing(password);
  const requested = fixture.wallets[0].meta.__id__;
  // The selected released wallet is index1: explicit-ID export is still lawful.
  await expect(
    ctx.handler(
      {} as any,
      new ShowSensitiveLegacyKeyRingDataMsg(requested, password)
    )
  ).resolves.toBe(fixture.expectations[0].text);
  const result = await heldOutcome(
    subject,
    () =>
      ctx.handler(
        {} as any,
        new ShowSensitiveLegacyKeyRingDataMsg(requested, password)
      ),
    async () => {
      await ctx.service.selectKeyRing(ctx.service.getKeyInfos()[0].id);
    }
  );
  expect(result.error).toBeInstanceOf(Error);
  expect(result.value).toBeUndefined();
  expect(ctx.vault.isLocked).toBe(false);
}, 60_000);

it("correct check rejects a replaced legacy source", async () => {
  const subject = await setupQueuedReleased();
  const { ctx, fixture } = subject;
  const result = await heldOutcome(
    subject,
    () => ctx.handler({} as any, new CheckLegacyKeyRingPasswordMsg(password)),
    async () => {
      const replacement = JSON.parse(canonical(fixture.wallets));
      replacement[0].meta.name = "replacement name";
      await ctx.legacy.set("key-multi-store", replacement);
    }
  );
  expect(result.error).toBeInstanceOf(Error);
  expectUnmigrated(ctx, false);
}, 60_000);

it.each(["wallets", "selected", "disabled"] as const)(
  "migration %s drift rejects before signup",
  async (drift) => {
    const subject = await setupQueuedReleased();
    const { ctx, fixture } = subject;
    let generation = 0;
    const result = await heldOutcome(
      subject,
      () => ctx.service.unlockKeyRing(password),
      async () => {
        if (drift === "wallets") {
          const replacement = JSON.parse(canonical(fixture.wallets));
          replacement[0].meta.name = "replacement name";
          await ctx.legacy.set("key-multi-store", replacement);
        } else if (drift === "selected")
          await ctx.legacy.set("key-store", fixture.wallets[0]);
        else fixture.disabled.push("cosmos");
        generation = ctx.vault.persistenceGeneration;
      }
    );
    expect(result.error).toBeInstanceOf(Error);
    expectUnmigrated(ctx, false);
    expect(ctx.vault.persistenceGeneration).toBe(generation);
    expect(ctx.interaction.dispatchEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      "keystore-changed",
      expect.anything()
    );
  },
  60_000
);

it("lawful queued migration commits before queued valid select and cold reopen", async () => {
  const subject = await setupQueuedReleased();
  const { ctx, fixture } = subject;
  const order: string[] = [];
  let selection: Promise<void> | undefined;
  let migrationSelected = "";
  const dispose = ctx.service.addIdentityTransitionHandler((event) => {
    order.push(event.reason + ":" + event.phase);
    if (event.reason === "migration" && event.phase === "committed") {
      migrationSelected = ctx.service.selectedVaultId;
      selection = ctx.service.selectKeyRing(ctx.service.getKeyInfos()[0].id);
    }
  });
  try {
    const result = await heldOutcome(
      subject,
      () => ctx.service.unlockKeyRing(password),
      async () => undefined
    );
    expect(result.error).toBeUndefined();
    await selection;
    const ids = ctx.service.getKeyInfos().map((info) => info.id);
    expect(migrationSelected).toBe(ids[1]);
    expect(ctx.service.selectedVaultId).toBe(ids[0]);
    expect(order).toEqual([
      "migration:begin",
      "migration:committed",
      "select:begin",
      "select:committed",
    ]);
    expect(
      Object.keys(ctx.vault.persistenceSections.migration.mapping)
    ).toHaveLength(fixture.wallets.length);
    const cold = await reopen(ctx, fixture.disabled);
    await cold.service.unlockKeyRing(password);
    expect(cold.service.getKeyInfos().map((info) => info.id)).toEqual(ids);
    expect(cold.service.selectedVaultId).toBe(ids[0]);
  } finally {
    dispose();
  }
}, 60_000);

it("queued select cannot revive a revoked migration", async () => {
  const subject = await setupQueuedReleased();
  const { ctx } = subject;
  let select!: Promise<unknown>;
  const result = await heldOutcome(
    subject,
    () => ctx.service.unlockKeyRing(password),
    async () => {
      select = ctx.service.selectKeyRing("missing").then(
        () => null,
        (error: unknown) => error
      );
      await ctx.service.lockKeyRing();
    }
  );
  expect(result.error).toBeInstanceOf(Error);
  await expect(select).resolves.toBeInstanceOf(Error);
  expectUnmigrated(ctx, false);
}, 60_000);

it("real producer timeout publishes nothing and explicit retry recovers", async () => {
  const subject = await setupQueuedReleased();
  const { ctx } = subject;
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
  const gate = subject.hold();
  const predecessorOutcome = gate.predecessor.catch((error: unknown) => error);
  const migration = ctx.service.unlockKeyRing(password).then(
    () => null,
    (error: unknown) => error
  );
  try {
    await bounded(
      Promise.race([
        gate.enqueued,
        migration.then(() => {
          throw new Error("Migration completed before enqueue");
        }),
      ]),
      "timeout producer enqueue"
    );
    jest.advanceTimersByTime(SCRYPT_INACTIVITY_TIMEOUT_MS);
    await expect(migration).resolves.toBeInstanceOf(Error);
    expectUnmigrated(ctx, false);
    expect(ctx.interaction.dispatchEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      "keystore-changed",
      expect.anything()
    );
  } finally {
    gate.release();
    await predecessorOutcome;
    await migration;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    jest.useRealTimers();
  }
  await ctx.service.unlockKeyRing(password);
  expect(ctx.service.needMigration).toBe(false);
}, 60_000);

it.each(["check", "export", "migrate"] as const)(
  "lock inside postdecrypt %s source reread revokes continuation",
  async (operation) => {
    const { ctx, fixture, legacy } = await setupQueuedReleased();
    let reads = 0;
    legacy.fault = async (edge, key) => {
      if (edge === "get" && key === "key-multi-store" && ++reads === 2) {
        await ctx.service.lockKeyRing();
      }
    };
    try {
      const request =
        operation === "check"
          ? ctx.handler({} as any, new CheckLegacyKeyRingPasswordMsg(password))
          : operation === "export"
          ? ctx.handler(
              {} as any,
              new ShowSensitiveLegacyKeyRingDataMsg(
                fixture.wallets[0].meta.__id__,
                password
              )
            )
          : ctx.service.unlockKeyRing(password);
      await expect(bounded(request, "source-reread producer")).rejects.toThrow(
        "revoked"
      );
      expect(reads).toBe(2);
      expectUnmigrated(ctx, false);
    } finally {
      legacy.fault = undefined;
    }
  },
  60_000
);
