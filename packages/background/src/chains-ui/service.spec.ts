import { webcrypto } from "crypto";
import { autorun } from "mobx";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { VaultService } from "../vault/service";
import { ACTIVE_KEY, CANDIDATE_PREFIX } from "../vault/persistence";
import { KeyRingService } from "../keyring/service";
import { CardanoVaultAdapter } from "../cardano/vault-adapter";
import {
  ChainsUIService,
  ChainUIEnabledPublicationAfterCommitError,
} from "./service";
import { getHandler } from "./handler";
import { EnableChainsMsg, DisableChainsMsg, ToggleChainsMsg } from "./messages";

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const password = "public-chains-ui-password";
const public24 = "abandon ".repeat(23) + "art";
const public12 = "abandon ".repeat(11) + "about";
const cardanoIds = ["mainnet", "preview", "preprod", "sanchonet"].map(
  (n) => `cardano-${n}`
);
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const chain = (
  chainId: string,
  features: string[] = [],
  evm = false
): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  rpc: "https://rpc.invalid.example",
  rest: "https://rest.invalid.example",
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  ...(evm
    ? { evm: { chainId: 9001, rpc: "https://evm.invalid.example" } }
    : {}),
});
const bitcoin: ModularChainInfo = {
  chainId: "bip122:public:native-segwit",
  chainName: "Bitcoin",
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId: "bip122:public",
    rpc: "https://btc.invalid.example",
    rest: "https://btc.invalid.example",
    bip44: { coinType: 0 },
    currencies: [currency],
  },
};
const starknet: ModularChainInfo = {
  chainId: "starknet:public",
  chainName: "Starknet",
  starknet: {
    chainId: "starknet:public",
    rpc: "https://stark.invalid.example",
    currencies: [],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
};
const entries = () => [
  chain("cosmos-1"),
  chain("evm-1", [], true),
  bitcoin,
  starknet,
  ...cardanoIds.map((id) => chain(id, ["cardano"])),
  chain("cardano-unknown", ["cardano"]),
  chain("cardano-fake"),
];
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
async function setup(store = new FaultStore("chains-ui-vault")) {
  const vault = new VaultService(store);
  const interaction = { dispatchEvent: jest.fn() },
    analytics = { logEvent: jest.fn() };
  const chains = new ChainsService(
    new MemoryKVStore("chains-ui-chains"),
    {
      kvStore: new MemoryKVStore("chains-ui-old-chains"),
      updaterKVStore: new MemoryKVStore("chains-ui-updater"),
    },
    entries(),
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    analytics as any,
    interaction as any,
    undefined
  );
  // Match production construction order; callback must not run during construction.
  const uiStore = new MemoryKVStore("chains-ui-ui");
  const ui: ChainsUIService = new ChainsUIService(
    uiStore,
    chains,
    vault,
    (id) => keyring.cardano.capability(id)
  );
  const keyring: KeyRingService = new KeyRingService(
    new MemoryKVStore("chains-ui-keyring"),
    {
      kvStore: new MemoryKVStore("chains-ui-legacy"),
      commonCrypto: {} as any,
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => [],
    },
    { sendMessage: async () => undefined } as any,
    chains,
    ui,
    interaction as any,
    vault,
    analytics as any,
    {} as any,
    []
  );
  await vault.init();
  await ui.init();
  await keyring.init();
  return {
    store,
    vault,
    chains,
    ui,
    keyring,
    uiStore,
    handler: getHandler(ui),
  };
}
async function add(
  ctx: Awaited<ReturnType<typeof setup>>,
  type = "mnemonic",
  mnemonic = public24
) {
  if (!ctx.vault.isSignedUp) await ctx.vault.signUp(password);
  return ctx.vault.addVault(
    "keyRing",
    { keyRingType: type, keyRingName: "public", keyRingMeta: {} },
    { mnemonic }
  );
}
const invoke = (
  ctx: Awaited<ReturnType<typeof setup>>,
  msg: EnableChainsMsg | DisableChainsMsg | ToggleChainsMsg
) => ctx.handler({} as any, msg);
function holdCandidate(store: FaultStore) {
  let hit!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => {
    hit = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  let fired = false;
  store.fault = async (edge, key) => {
    if (!fired && edge === "before" && key.startsWith(CANDIDATE_PREFIX)) {
      fired = true;
      hit();
      await held;
    }
  };
  return { reached, release };
}

it("real public24 defaults and all projections use sole authoritative capability", async () => {
  const ctx = await setup(),
    id = await add(ctx);
  expect(ctx.keyring.cardano.capability(id)).toBe("unknown");
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual(["cosmos", "evm"]);
  await ctx.keyring.cardano.refreshCapabilities();
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual([
    "cosmos",
    "evm",
    ...cardanoIds,
  ]);
  expect(
    ctx.ui.enabledModularChainInfosForVault(id).map((c) => c.chainId)
  ).toEqual(["cosmos-1", "evm-1", ...cardanoIds]);
  for (const chainId of cardanoIds) {
    expect(ctx.ui.isEnabled(id, chainId)).toBe(true);
    expect(ctx.ui.getVaultsByEnabledChain(chainId)).toEqual([id]);
    expect(ctx.ui.allEnabledChainIdentifiers).toContain(chainId);
  }
  expect(ctx.ui.enabledChainIdentifiersForVault("missing")).toEqual([]);
});

it.each([
  ["mnemonic", public12],
  ["private-key", public24],
  ["ledger", public24],
  ["keystone", public24],
])(
  "%s unsupported vault cannot default/enable/toggle persisted Cardano",
  async (type, mnemonic) => {
    const ctx = await setup(),
      id = await add(ctx, type, mnemonic);
    await ctx.keyring.cardano.refreshCapabilities();
    expect(ctx.keyring.cardano.capability(id)).toBe("unsupported");
    await ctx.vault.updatePersistenceSections((p) => ({
      ...p,
      enabledChains: { [id]: cardanoIds },
    }));
    expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual([]);
    expect(ctx.ui.getVaultsByEnabledChain(cardanoIds[0])).toEqual([]);
    expect(ctx.ui.allEnabledChainIdentifiers).toEqual([]);
    await invoke(ctx, new EnableChainsMsg(id, cardanoIds));
    await invoke(ctx, new ToggleChainsMsg(id, cardanoIds));
    expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual([]);
  }
);

it("cached default/persisted/vault/all projections refresh after actual unlock; supported stays supported locked", async () => {
  const ctx = await setup(),
    id = await add(ctx),
    defaultId = await add(ctx);
  await ctx.vault.updatePersistenceSections((p) => ({
    ...p,
    enabledChains: { [id]: cardanoIds },
  }));
  await ctx.keyring.lockKeyRing();
  const observed: unknown[] = [];
  const dispose = autorun(() =>
    observed.push([
      ctx.ui.enabledChainIdentifiersForVault(id).slice(),
      ctx.ui.enabledChainIdentifiersForVault(defaultId).slice(),
      ctx.ui.getVaultsByEnabledChain(cardanoIds[0]).slice(),
      ctx.ui.allEnabledChainIdentifiers.slice(),
    ])
  );
  expect(ctx.keyring.cardano.capability(id)).toBe("unknown");
  expect(ctx.ui.isEnabled(id, cardanoIds[0])).toBe(false);
  await ctx.keyring.unlockKeyRing(password);
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual(cardanoIds);
  expect(ctx.ui.getVaultsByEnabledChain(cardanoIds[0])).toEqual([
    id,
    defaultId,
  ]);
  expect(ctx.ui.allEnabledChainIdentifiers).toEqual(
    expect.arrayContaining(cardanoIds)
  );
  expect(observed.length).toBeGreaterThan(1);
  await ctx.keyring.lockKeyRing();
  expect(ctx.keyring.cardano.capability(id)).toBe("supported");
  expect(ctx.ui.isEnabled(id, cardanoIds[0])).toBe(true);
  const cold = await setup(ctx.store);
  expect(cold.vault.isLocked).toBe(true);
  expect(cold.ui.enabledChainIdentifiersForVault(id)).toEqual(cardanoIds);
  dispose();
});

it("rejects forged/unregistered Cardano IDs before identifier aliasing", async () => {
  const ctx = await setup(),
    id = await add(ctx);
  await ctx.keyring.cardano.refreshCapabilities();
  await invoke(ctx, new DisableChainsMsg(id, cardanoIds));
  const forged = [
    "cardano-mainnet-1",
    "cardano-mainnet-999",
    "cardano-unknown",
    "cardano-fake",
    "cardano-missing",
  ];
  await invoke(ctx, new EnableChainsMsg(id, forged));
  await invoke(ctx, new ToggleChainsMsg(id, forged));
  for (const chainId of [...cardanoIds, ...forged])
    expect(ctx.ui.isEnabled(id, chainId)).toBe(false);
  await ctx.vault.updatePersistenceSections((p) => ({
    ...p,
    enabledChains: { [id]: forged },
  }));
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual([]);
  await invoke(ctx, new EnableChainsMsg(id, cardanoIds));
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual(cardanoIds);
  expect(ctx.ui.isEnabled(id, "cardano-mainnet-999")).toBe(false);
  expect(ctx.ui.getVaultsByEnabledChain("cardano-mainnet-999")).toEqual([]);
});

it("actual async handler preserves all modular families and FIFO durable restart", async () => {
  const ctx = await setup(),
    id = await add(ctx);
  await ctx.keyring.cardano.refreshCapabilities();
  const ids = [
    "cosmos-1",
    "evm-1",
    bitcoin.chainId,
    starknet.chainId,
    ...cardanoIds,
  ];
  await invoke(ctx, new DisableChainsMsg(id, ids));
  const gate = holdCandidate(ctx.store),
    listener = jest.fn();
  ctx.ui.addChainUIEnabledChangedHandler(listener);
  let replied = false;
  const first = Promise.resolve(
    invoke(ctx, new EnableChainsMsg(id, [bitcoin.chainId, ...cardanoIds]))
  ).then((v) => {
    replied = true;
    return v;
  });
  await gate.reached;
  const second = invoke(
    ctx,
    new EnableChainsMsg(id, [starknet.chainId, "cosmos-1", "evm-1"])
  );
  expect(replied).toBe(false);
  expect(listener).not.toHaveBeenCalled();
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual([]);
  gate.release();
  await Promise.all([first, second]);
  ctx.store.fault = undefined;
  expect(listener).toHaveBeenCalledTimes(2);
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual(
    expect.arrayContaining([
      "cosmos",
      "evm",
      bitcoin.chainId,
      starknet.chainId,
      ...cardanoIds,
    ])
  );
  const cold = await setup(ctx.store);
  expect(cold.ui.enabledChainIdentifiersForVault(id)).toEqual(
    ctx.ui.enabledChainIdentifiersForVault(id)
  );
  await cold.keyring.unlockKeyRing(password);
  await invoke(cold, new ToggleChainsMsg(id, ids));
  expect(cold.ui.enabledChainIdentifiersForVault(id)).toEqual([]);
  await invoke(cold, new ToggleChainsMsg(id, ids));
  expect(cold.ui.allEnabledChainIdentifiers).toEqual(
    expect.arrayContaining([bitcoin.chainId, starknet.chainId, ...cardanoIds])
  );
  expect(await ctx.uiStore.get("enabledChainIdentifiesMap")).toBeUndefined();
});

it("failed storage cannot publish or reply success; publication failure identifies committed result", async () => {
  const ctx = await setup(),
    id = await add(ctx);
  await ctx.keyring.cardano.refreshCapabilities();
  const listener = jest.fn();
  ctx.ui.addChainUIEnabledChangedHandler(listener);
  const before = ctx.ui.enabledChainIdentifiersForVault(id).slice();
  ctx.store.fault = (edge, key) => {
    if (edge === "before" && key === ACTIVE_KEY)
      throw new Error("public write failure");
  };
  await expect(
    invoke(ctx, new DisableChainsMsg(id, [cardanoIds[0]]))
  ).rejects.toThrow("public write failure");
  expect(listener).not.toHaveBeenCalled();
  expect(ctx.ui.enabledChainIdentifiersForVault(id)).toEqual(before);
  ctx.store.fault = undefined;
  const cold = await setup(ctx.store);
  expect(cold.ui.enabledChainIdentifiersForVault(id)).toEqual(before);
  listener.mockImplementation(() => {
    throw new Error("public listener failure");
  });
  await expect(
    invoke(ctx, new DisableChainsMsg(id, [cardanoIds[0]]))
  ).rejects.toBeInstanceOf(ChainUIEnabledPublicationAfterCommitError);
  expect(ctx.ui.isEnabled(id, cardanoIds[0])).toBe(false);
  expect((await setup(ctx.store)).ui.isEnabled(id, cardanoIds[0])).toBe(false);
});

it("actual production init injects sole adapter lazily and initializes vault/UI before KeyRing", async () => {
  // Execute the production composition; stop at the next unrelated family lifecycle.
  const { init } = await import("../index");
  const { KeyRingCosmosService } = await import("../keyring-cosmos/service");
  const stores = new Map<string, MemoryKVStore>();
  const storeCreator = (name: string) => {
    if (!stores.has(name))
      stores.set(name, new MemoryKVStore(`chains-ui-production-${name}`));
    const store = stores.get(name);
    if (!store) throw new Error("Missing synthetic store");
    return store;
  };
  const seed = new VaultService(storeCreator("vault"));
  await seed.init();
  await seed.signUp(password);
  const id = await seed.addVault(
    "keyRing",
    { keyRingType: "mnemonic", keyRingName: "public", keyRingMeta: {} },
    { mnemonic: public24 }
  );
  await seed.updatePersistenceSections((p) => ({
    ...p,
    enabledChains: { [id]: cardanoIds },
  }));
  await seed.lock();
  const order: string[] = [];
  const uiInstances: ChainsUIService[] = [];
  const uiInit = ChainsUIService.prototype.init,
    vaultInit = VaultService.prototype.init,
    ringInit = KeyRingService.prototype.init;
  const uiSpy = jest
    .spyOn(ChainsUIService.prototype, "init")
    .mockImplementation(async function (this: ChainsUIService) {
      uiInstances.push(this);
      order.push("ui");
      await uiInit.call(this);
    });
  const vaultSpy = jest
    .spyOn(VaultService.prototype, "init")
    .mockImplementation(async function (this: VaultService) {
      order.push("vault");
      await vaultInit.call(this);
    });
  const ringSpy = jest
    .spyOn(KeyRingService.prototype, "init")
    .mockImplementation(async function (this: KeyRingService) {
      order.push("keyring");
      await ringInit.call(this);
    });
  const capability = jest.spyOn(CardanoVaultAdapter.prototype, "capability");
  const sentinel = new Error("chains UI composition boundary");
  const stop = jest
    .spyOn(KeyRingCosmosService.prototype, "init")
    .mockRejectedValue(sentinel);
  const handlers = new Map<string, any>();
  try {
    const root = init(
      {
        registerMessage: jest.fn(),
        addHandler: (route: string, handler: any) =>
          handlers.set(route, handler),
      } as any,
      storeCreator,
      { sendMessage: async () => undefined } as any,
      undefined,
      entries(),
      [],
      [],
      [],
      {},
      [],
      { organizationName: "public", repoName: "unused", branchName: "unused" },
      {} as any,
      () => undefined,
      "https://public.invalid",
      { commonCrypto: {} as any, getDisabledChainIdentifiers: async () => [] },
      { platform: "extension", mobileOS: "" },
      true,
      "https://public.invalid"
    );
    expect(capability).not.toHaveBeenCalled();
    await expect(root.initFn()).rejects.toBe(sentinel);
    expect(order).toEqual(["vault", "ui", "keyring"]);
    expect(uiInstances).toHaveLength(1);
    const actualUI = uiInstances[0];
    expect(actualUI.enabledChainIdentifiersForVault(id)).toEqual([]);
    await root.keyRingService.unlockKeyRing(password);
    expect(actualUI.enabledChainIdentifiersForVault(id)).toEqual(cardanoIds);
    expect(
      capability.mock.instances.every(
        (adapter) => (adapter as unknown) === root.keyRingService.cardano
      )
    ).toBe(true);
    expect(handlers.has("chains-ui")).toBe(true);
    await handlers.get("chains-ui")(
      {} as any,
      new DisableChainsMsg(id, [cardanoIds[0]])
    );
    expect(actualUI.isEnabled(id, cardanoIds[0])).toBe(false);
  } finally {
    uiSpy.mockRestore();
    vaultSpy.mockRestore();
    ringSpy.mockRestore();
    capability.mockRestore();
    stop.mockRestore();
  }
});
