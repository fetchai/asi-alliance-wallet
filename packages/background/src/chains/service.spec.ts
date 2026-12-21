import {
  MemoryKVStore,
  applyNetworkProjectionBundle,
} from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import type { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { Env, Message, Router } from "@keplr-wallet/router";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import { init } from "./init";
import { NetworkAuthority } from "./authority";
import {
  GetNetworkProjectionMsg,
  SelectSelectedChainMsg,
  SetSelectedChainMsg,
  GetNetworkMsg,
  GetChainInfosWithCoreTypesMsg,
  SetChainEndpointsMsg,
} from "./messages";
import {
  addNetworkSurfacesSyncListener,
  NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
} from "./network-surfaces-sync-fanout";
import type { PermissionService } from "../permission";
import { KeyRingEthereumService } from "../keyring-ethereum/service";
import { ChainsService } from "./service";

const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const cosmos = (
  chainId: string,
  features: string[] = [],
  evmId?: number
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
  ...(evmId === undefined
    ? {}
    : { evm: { chainId: evmId, rpc: "https://evm.invalid.example" } }),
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
const networks = ["mainnet", "preview", "preprod", "sanchonet"];
const makeService = (
  entries: (ChainInfo | ModularChainInfo)[] = [
    cosmos("cosmos-1"),
    cosmos("eip155:1", [], 1),
    cosmos("evm-cosmos-1", ["eth-address-gen"], 9001),
    bitcoin,
    starknet,
    ...networks.map((network) => cosmos(`cardano-${network}`, ["cardano"])),
  ],
  kvStore = new MemoryKVStore("registry-transport")
) =>
  new ChainsService(
    kvStore,
    {
      kvStore: new MemoryKVStore("legacy-registry-migration"),
      updaterKVStore: new MemoryKVStore("legacy-registry-updater"),
    },
    entries,
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    { logEventIgnoreError: jest.fn() } as unknown as ConstructorParameters<
      typeof ChainsService
    >[5],
    { dispatchEvent: jest.fn() } as unknown as ConstructorParameters<
      typeof ChainsService
    >[6],
    undefined
  );

describe("ChainsService registered family seam", () => {
  it.each([
    ["cosmos-1", "cosmos"],
    ["evm-cosmos-1", "evm"],
    ["eip155:1", "evm"],
    [bitcoin.chainId, "bitcoin"],
    [starknet.chainId, "starknet"],
    ...networks.map((network) => [`cardano-${network}`, "cardano"]),
  ])("resolves actual registered %s as %s", (chainId, family) => {
    const service = makeService();
    expect(service.resolveRegisteredChainFamily(chainId)?.family).toBe(family);
    expect(service.hasModularChainInfo(chainId)).toBe(true);
    expect(service.getModularChainInfoOrThrow(chainId).chainId).toBe(chainId);
    expect(service.hasChainInfo(chainId)).toBe(
      family === "cosmos" || family === "evm" || family === "cardano"
    );
    if (family === "cardano") {
      expect(service.getChainInfoOrThrow(chainId).features).toContain(
        "cardano"
      );
      expect(
        service.getChainInfos().some((info) => info.chainId === chainId)
      ).toBe(true);
    }
  });

  it("refuses aliases accepted by legacy identifier lookups", () => {
    const service = makeService();
    expect(service.hasChainInfo("cosmos-2")).toBe(true);
    expect(service.resolveRegisteredChainFamily("cosmos-2")).toBeUndefined();
    expect(
      service.resolveRegisteredChainFamily("cardano-preview-1")
    ).toBeUndefined();
    expect(
      service.resolveRegisteredChainFamily("cardano-unknown")
    ).toBeUndefined();
    expect(service.resolveRegisteredChainFamily("missing")).toBeUndefined();
  });

  it("rejects registered unknown or unflagged Cardano", () => {
    const service = makeService([
      cosmos("cardano-unknown", ["cardano"]),
      cosmos("cardano-preview"),
    ]);
    expect(
      service.resolveRegisteredChainFamily("cardano-unknown")
    ).toBeUndefined();
    expect(
      service.resolveRegisteredChainFamily("cardano-preview")
    ).toBeUndefined();
  });

  it("observes actual suggested registry additions and removals", async () => {
    const service = makeService();
    const chain = cosmos("public-custom-1");
    expect(service.resolveRegisteredChainFamily(chain.chainId)).toBeUndefined();
    await service.addSuggestedChainInfo(chain, undefined, true);
    expect(service.resolveRegisteredChainFamily(chain.chainId)?.family).toBe(
      "cosmos"
    );
    await service.removeSuggestedChainInfo(chain.chainId);
    expect(service.resolveRegisteredChainFamily(chain.chainId)).toBeUndefined();
  });

  it("keeps EVM per-origin selection, explicit override and default independent", async () => {
    const service = makeService();
    const current = new Map([
      ["https://one.example", "evm-cosmos-1"],
      ["https://two.example", "eip155:1"],
    ]);
    const permission = {
      getCurrentChainIdForEVM: (origin: string) => current.get(origin),
    } as PermissionService;
    const ethereum = new KeyRingEthereumService(
      service,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      permission,
      {} as never,
      {} as never,
      {} as never
    );
    const env = { isInternalMsg: false } as Env;
    service.setSelectedChain("cardano-preview");
    expect(
      service.resolveRegisteredChainFamily("cardano-preview")?.family
    ).toBe("cardano");
    await expect(
      ethereum.request(env, "https://one.example", "eth_chainId")
    ).resolves.toBe("0x2329");
    await expect(
      ethereum.request(env, "https://two.example", "net_version")
    ).resolves.toBe("1");
    await expect(
      ethereum.request(env, "https://unset.example", "eth_chainId")
    ).resolves.toBe("0x1");
    await expect(
      ethereum.request(
        env,
        "https://one.example",
        "eth_chainId",
        undefined,
        undefined,
        "eip155:1"
      )
    ).resolves.toBe("0x1");
    expect(current.get("https://one.example")).toBe("evm-cosmos-1");
    expect(
      ethereum.getNewCurrentChainIdFromRequest("wallet_switchEthereumChain", [
        { chainId: "0x2329" },
      ])
    ).toBe("evm-cosmos-1");
  });
});

// Use production Router decoding/guards and the actual chains init registration.
class TransportRouter extends Router {
  constructor(service: ChainsService) {
    super((sender) => ({
      sender,
      isInternalMsg: sender.id === "public-wallet-fixture",
      requestInteraction: async () => {
        throw new Error("Unexpected interaction");
      },
    }));
    this.addGuard(ExtensionGuards.checkMessageIsInternal);
    init(
      this,
      service,
      {} as never,
      {
        checkOrGrantGetChainInfosWithoutEndpointsPermission: async () =>
          undefined,
      } as never
    );
  }
  protected attachHandler(): void {}
  protected detachHandler(): void {}
  send<R>(msg: Message<R>, internal = true): Promise<R> {
    return this.handleMessage(
      { type: msg.type(), msg: JSON.parse(JSON.stringify(msg)) },
      {
        id: internal ? "public-wallet-fixture" : "external-page",
        url: "https://public.example",
      }
    ) as Promise<R>;
  }
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const transport = () => {
  const kv = new MemoryKVStore("registry-public-fixture");
  const service = makeService(undefined, kv);
  const router = new TransportRouter(service);
  return { kv, service, router };
};

describe("ChainsService authority transport", () => {
  it("stale lookup remains absent", () => {
    expect(makeService().getChainInfo("stale-1")).toBeUndefined();
  });
  it("malformed lookup remains absent", () => {
    expect(
      makeService().getChainInfo("!!!not-a-valid-chain-id")
    ).toBeUndefined();
  });
  it("finds the actual embedded chain", () => {
    expect(makeService().getChainInfo("cosmos-1")?.chainId).toBe("cosmos-1");
  });
  it.each(["stale-1", "!!!not-a-valid-chain-id"])(
    "throwing lookup rejects %s",
    (id) => {
      expect(() => makeService().getChainInfoOrThrow(id)).toThrow();
    }
  );
  it("failed hydration closes the projection transport", async () => {
    const { kv, router } = transport();
    jest
      .spyOn(kv, "get")
      .mockRejectedValue(new Error("public fixture read failure"));
    await expect(router.send(new GetNetworkProjectionMsg())).rejects.toThrow(
      /hydration failed/
    );
  });
  it("hydration and repeated projection reads retain one committed revision", async () => {
    const { kv, router } = transport();
    const first = await router.send(new GetNetworkProjectionMsg());
    const writes = jest.spyOn(kv, "set");
    expect(
      (await router.send(new GetNetworkProjectionMsg())).selection
    ).toEqual(first.selection);
    expect(first.selection).toEqual({ chainId: "cosmos-1", revision: 1 });
    expect(writes).not.toHaveBeenCalled();
  });
  it("unknown selection fails without altering the committed projection", async () => {
    const { router } = transport();
    const before = await router.send(new GetNetworkProjectionMsg());
    await expect(
      router.send(new SelectSelectedChainMsg("stale-1"))
    ).rejects.toThrow();
    expect(await router.send(new GetNetworkProjectionMsg())).toEqual(before);
  });
  it("registered ACK carries the real revision and legacy select returns void", async () => {
    const { kv, router } = transport();
    await router.send(new GetNetworkProjectionMsg());
    const ack = await router.send(
      new SelectSelectedChainMsg("cardano-preview")
    );
    expect(ack).toEqual({ chainId: "cardano-preview", revision: 2 });
    expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toMatchObject(ack);
    await expect(
      router.send(new SetSelectedChainMsg("cosmos-1"))
    ).resolves.toBeUndefined();
    expect((await router.send(new GetNetworkMsg()))?.chainId).toBe("cosmos-1");
  });
  it("no registry fails hydration", async () => {
    await expect(makeService([]).getNetworkProjection()).rejects.toThrow(
      "No chain infos available"
    );
  });
  it("modular-only selection belongs to the same actual modular registry", async () => {
    const { router } = transport();
    for (const id of [
      bitcoin.chainId,
      starknet.chainId,
      "cardano-preview",
      "eip155:1",
    ]) {
      const ack = await router.send(new SelectSelectedChainMsg(id));
      const bundle = await router.send(new GetNetworkProjectionMsg());
      expect(bundle.selection).toEqual(ack);
      expect(bundle.modularChainInfos.some((info) => info.chainId === id)).toBe(
        true
      );
    }
    const bundle = await router.send(new GetNetworkProjectionMsg());
    expect(bundle.modularChainInfos).toHaveLength(9);
    expect(bundle.chainInfos).toHaveLength(7);
    expect(typeof applyNetworkProjectionBundle).toBe("function");
    const legacy = await router.send(new GetChainInfosWithCoreTypesMsg());
    expect(legacy.modulrChainInfos).toEqual(bundle.modularChainInfos);
  });
  it("queued projection/select/projection uses one FIFO", async () => {
    const { router } = transport();
    const [first, ack, second] = await Promise.all([
      router.send(new GetNetworkProjectionMsg()),
      router.send(new SelectSelectedChainMsg("cardano-preview")),
      router.send(new GetNetworkProjectionMsg()),
    ]);
    expect(first.selection).toEqual({ chainId: "cosmos-1", revision: 1 });
    expect(ack).toEqual({ chainId: "cardano-preview", revision: 2 });
    expect(second.selection).toEqual(ack);
  });
  it("add/remove/projection maintains selected membership", async () => {
    const { service, router } = transport();
    const add = service.addSuggestedChainInfo(
      cosmos("public-custom-1"),
      undefined,
      true
    );
    const duringAdd = await router.send(new GetNetworkProjectionMsg());
    await add;
    expect(
      duringAdd.modularChainInfos.some(
        (info) => info.chainId === "public-custom-1"
      )
    ).toBe(true);
    const remove = service.removeSuggestedChainInfo("public-custom-1");
    const afterRemove = await router.send(new GetNetworkProjectionMsg());
    await remove;
    expect(
      afterRemove.modularChainInfos.some(
        (info) => info.chainId === "public-custom-1"
      )
    ).toBe(false);
    for (const bundle of [duringAdd, afterRemove]) {
      expect(
        bundle.modularChainInfos.some(
          (info) => info.chainId === bundle.selection.chainId
        )
      ).toBe(true);
    }
  });
  it("projection fails closed on non-exact selected membership", async () => {
    const { service, router } = transport();
    await router.send(new GetNetworkProjectionMsg());
    jest
      .spyOn(service, "getModularChainInfos")
      .mockReturnValue([{ ...bitcoin }]);
    await expect(router.send(new GetNetworkProjectionMsg())).rejects.toThrow(
      /not present in chain registry/
    );
  });
});

describe("committed transport boundaries", () => {
  it("actual router guard rejects both privileged commands externally", async () => {
    const { kv, router } = transport();
    const writes = jest.spyOn(kv, "set");
    await expect(
      router.send(new GetNetworkProjectionMsg(), false)
    ).rejects.toThrow("Permission rejected");
    await expect(
      router.send(new SelectSelectedChainMsg("cardano-preview"), false)
    ).rejects.toThrow("Permission rejected");
    expect(writes).not.toHaveBeenCalled();
    await expect(router.send(new SelectSelectedChainMsg(""))).rejects.toThrow(
      "Chain info not set"
    );
  });
  it("ACK and publication wait for durable selection; failed save publishes nothing", async () => {
    const { kv, router } = transport();
    await router.send(new GetNetworkProjectionMsg());
    const save = kv.set.bind(kv),
      entered = deferred(),
      release = deferred();
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === NetworkAuthority.SNAPSHOT_KV_KEY) {
        entered.resolve();
        await release.promise;
      }
      return save(key, value);
    });
    const received: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((payload) => {
      received.push(payload);
    });
    try {
      let acknowledged = false;
      const pending = router
        .send(new SelectSelectedChainMsg("cardano-preview"))
        .then((ack) => {
          acknowledged = true;
          return ack;
        });
      await entered.promise;
      expect(acknowledged).toBe(false);
      expect(received).toEqual([]);
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toMatchObject({
        chainId: "cosmos-1",
        revision: 1,
      });
      release.resolve();
      expect(await pending).toEqual({
        chainId: "cardano-preview",
        revision: 2,
      });
      expect(received).toEqual([
        {
          type: NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
          chainId: "cardano-preview",
          revision: 2,
          configGeneration: 0,
        },
      ]);
      received.length = 0;
      jest
        .spyOn(kv, "set")
        .mockRejectedValue(new Error("public durable failure"));
      await expect(
        router.send(new SelectSelectedChainMsg("cosmos-1"))
      ).rejects.toThrow("public durable failure");
      expect(received).toEqual([]);
      expect(
        (await router.send(new GetNetworkProjectionMsg())).selection
      ).toEqual({ chainId: "cardano-preview", revision: 2 });
    } finally {
      off();
      release.resolve();
    }
  });
  it("caller mutation cannot mutate nested registry or authority", async () => {
    const { router } = transport();
    const original = await router.send(new GetNetworkProjectionMsg());
    const bundle = await router.send(new GetNetworkProjectionMsg());
    bundle.selection.revision = 999;
    const changedCosmosCurrency: ChainInfo["currencies"][number] = {
      ...bundle.chainInfos[0].currencies[0],
      coinDenom: "changed",
    };
    bundle.chainInfos[0].currencies[0] = changedCosmosCurrency;
    const btc = bundle.modularChainInfos.find((info) => "bitcoin" in info)!;
    if ("bitcoin" in btc) {
      const changedBitcoinCurrency: (typeof btc.bitcoin.currencies)[number] = {
        ...btc.bitcoin.currencies[0],
        coinDenom: "changed",
      };
      btc.bitcoin.currencies[0] = changedBitcoinCurrency;
    }
    bundle.modularChainInfos.length = 0;
    expect(await router.send(new GetNetworkProjectionMsg())).toEqual(original);
  });
  it("endpoint apply/projection serialize and publish only after persistence, same revision", async () => {
    const { kv, service, router } = transport();
    const before = await router.send(new GetNetworkProjectionMsg());
    const save = kv.set.bind(kv),
      entered = deferred(),
      release = deferred();
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === "endpoints/endpoints") {
        entered.resolve();
        await release.promise;
      }
      return save(key, value);
    });
    const received: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((payload) => {
      received.push(payload);
    });
    try {
      const pending = router.send(
        new SetChainEndpointsMsg(
          "cosmos-1",
          "https://updated.public.example",
          undefined,
          undefined
        )
      );
      await entered.promise;
      let readDone = false;
      const read = router.send(new GetNetworkProjectionMsg()).then((bundle) => {
        readDone = true;
        return bundle;
      });
      await Promise.resolve();
      expect(readDone).toBe(false);
      expect(received).toEqual([]);
      expect(service.getChainInfoOrThrow("cosmos-1").rpc).toBe(
        "https://rpc.invalid.example"
      );
      release.resolve();
      await pending;
      const after = await read;
      expect(after.selection).toEqual(before.selection);
      expect(
        after.chainInfos.find((info) => info.chainId === "cosmos-1")?.rpc
      ).toBe("https://updated.public.example");
      expect(await kv.get("endpoints/endpoints")).toEqual([
        { chainId: "cosmos-1", rpc: "https://updated.public.example" },
      ]);
      expect(received).toEqual([
        {
          type: NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
          ...before.selection,
          configGeneration: after.configGeneration,
        },
      ]);
      received.length = 0;
      jest
        .spyOn(kv, "set")
        .mockRejectedValue(new Error("endpoint persistence failure"));
      await expect(service.clearEndpoint("cosmos-1")).rejects.toThrow(
        "endpoint persistence failure"
      );
      expect(await router.send(new GetNetworkProjectionMsg())).toEqual(after);
      expect(received).toEqual([]);
    } finally {
      off();
      release.resolve();
    }
  });
  it("registry add publishes after durable write; failure leaves registry unchanged", async () => {
    const { kv, service, router } = transport();
    await router.send(new GetNetworkProjectionMsg());
    const save = kv.set.bind(kv),
      entered = deferred(),
      release = deferred();
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === "suggestedChainInfo/chainInfos") {
        entered.resolve();
        await release.promise;
      }
      return save(key, value);
    });
    const received: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((payload) => {
      received.push(payload);
    });
    try {
      const add = service.addSuggestedChainInfo(
        cosmos("public-extra-1"),
        undefined,
        true
      );
      await entered.promise;
      expect(
        service
          .getModularChainInfos()
          .some((info) => info.chainId === "public-extra-1")
      ).toBe(false);
      expect(received).toEqual([]);
      release.resolve();
      await add;
      expect(
        (await kv.get<ChainInfo[]>("suggestedChainInfo/chainInfos"))?.[0]
          .chainId
      ).toBe("public-extra-1");
      expect(received).toHaveLength(1);
      received.length = 0;
      jest
        .spyOn(kv, "set")
        .mockRejectedValue(new Error("registry persistence failure"));
      await expect(
        service.addSuggestedChainInfo(
          cosmos("public-failed-1"),
          undefined,
          true
        )
      ).rejects.toThrow("registry persistence failure");
      expect(service.hasModularChainInfo("public-failed-1")).toBe(false);
      await expect(
        service.removeSuggestedChainInfo("public-extra-1")
      ).rejects.toThrow("registry persistence failure");
      expect(service.hasModularChainInfo("public-extra-1")).toBe(true);
      expect(received).toEqual([]);
    } finally {
      off();
      release.resolve();
    }
  });
  it("clear-all rejects selected suggested chain before any deletion", async () => {
    const { kv, service, router } = transport();
    await service.addSuggestedChainInfo(
      cosmos("public-first-1"),
      undefined,
      true
    );
    await service.addSuggestedChainInfo(
      cosmos("public-selected-1"),
      undefined,
      true
    );
    await router.send(new SelectSelectedChainMsg("public-selected-1"));
    const writes = jest.spyOn(kv, "set");
    await expect(service.clearAllSuggestedChainInfos()).rejects.toThrow(
      "Cannot remove the selected chain"
    );
    expect(writes).not.toHaveBeenCalled();
    expect(service.hasModularChainInfo("public-first-1")).toBe(true);
    expect(service.hasModularChainInfo("public-selected-1")).toBe(true);
  });
  it("publication errors do not roll back durable ACK; fanout reaches pages/content", async () => {
    const { kv, router } = transport();
    await router.send(new GetNetworkProjectionMsg());
    const previous = Object.getOwnPropertyDescriptor(globalThis, "browser");
    const runtime = jest.fn().mockRejectedValue(new Error("closed page"));
    const tabsSend = jest.fn().mockRejectedValue(new Error("closed content"));
    Object.defineProperty(globalThis, "browser", {
      configurable: true,
      value: {
        runtime: { sendMessage: runtime },
        tabs: { query: async () => [{ id: 7 }, {}], sendMessage: tabsSend },
      },
    });
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const off = addNetworkSurfacesSyncListener(() => {
      throw new Error("failed local listener");
    });
    try {
      const ack = await router.send(
        new SelectSelectedChainMsg("cardano-preview")
      );
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toMatchObject(ack);
      const payload = {
        type: NETWORK_SURFACES_SYNC_MESSAGE_TYPE,
        ...ack,
        configGeneration: 0,
      };
      expect(runtime).toHaveBeenCalledWith(payload);
      expect(tabsSend).toHaveBeenCalledWith(7, payload);
    } finally {
      off();
      warn.mockRestore();
      if (previous) Object.defineProperty(globalThis, "browser", previous);
      else Reflect.deleteProperty(globalThis, "browser");
    }
  });
});

describe("durable lawful repository metadata restart", () => {
  const evmCurrency = {
    coinDenom: "BNB",
    coinMinimalDenom: "wei",
    coinDecimals: 18,
  };
  const evm = () => ({
    ...cosmos("eip155:56", ["eth-address-gen", "eth-key-sign"], 56),
    bip44: { coinType: 60 },
    stakeCurrency: evmCurrency,
    currencies: [evmCurrency],
    feeCurrencies: [evmCurrency],
  });
  const entries = () => [cosmos("cosmos-1"), evm()];
  const repository = (chain: "evm" | "cosmos") => {
    const entry = chain === "evm" ? evm() : cosmos("cosmos-1");
    const value: any = {
      ...entry,
      chainName: "Acknowledged repository metadata",
      rpc: "https://repository.invalid.example",
      rest: "https://repository.invalid.example",
    };
    if (chain === "evm") {
      delete value.stakeCurrency;
      delete value.features;
    }
    return value;
  };
  const serve = (data: unknown) =>
    jest.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: () => "application/json" },
      // Parse in the test realm, as a browser Response would, for MemoryKV's plain-data check.
      json: async () => JSON.parse(JSON.stringify(data)),
    } as unknown as Response);

  it.each(["evm", "cosmos"] as const)(
    "%s producer ACK waits for durable write and fresh same-KV init/afterInit restores projection",
    async (chain) => {
      const kv = new MemoryKVStore("chains-service-" + chain),
        service = makeService(entries(), kv),
        router = new TransportRouter(service);
      await router.send(new GetNetworkProjectionMsg());
      const metadata = repository(chain),
        http = serve(metadata),
        save = kv.set.bind(kv),
        entered = deferred(),
        release = deferred();
      const write = jest
        .spyOn(kv, "set")
        .mockImplementation(async (key, value) => {
          if (key === NetworkAuthority.SNAPSHOT_KV_KEY) {
            entered.resolve();
            await release.promise;
          }
          return save(key, value);
        });
      try {
        let acknowledged = false;
        const update = service
          .tryUpdateChainInfoFromRepo(metadata.chainId)
          .then((value) => {
            acknowledged = true;
            return value;
          });
        await entered.promise;
        expect(acknowledged).toBe(false);
        expect(
          (await kv.get<any>(NetworkAuthority.SNAPSHOT_KV_KEY)).projection.repo
        ).toEqual([]);
        release.resolve();
        expect(await update).toBe(true);
        write.mockRestore();
        expect(http).toHaveBeenCalledWith(
          expect.stringContaining(chain === "evm" ? "/evm/" : "/cosmos/"),
          expect.anything()
        );
        const committed = await kv.get<any>(NetworkAuthority.SNAPSHOT_KV_KEY);
        expect(committed.projection.repo).toHaveLength(1);
        expect(committed.projection.repo[0].stakeCurrency).toEqual(
          chain === "evm" ? undefined : currency
        );
        const fresh = makeService(entries(), kv);
        await fresh.init();
        await fresh.afterInit();
        const freshProjection = await new TransportRouter(fresh).send(
          new GetNetworkProjectionMsg()
        );
        expect(freshProjection.selection.revision).toBe(committed.revision);
        expect(fresh.getChainInfoOrThrow(metadata.chainId).chainName).toBe(
          metadata.chainName
        );
        expect(
          (await kv.get<any>(NetworkAuthority.SNAPSHOT_KV_KEY)).projection
            .repo[0].stakeCurrency
        ).toEqual(chain === "evm" ? undefined : currency);
      } finally {
        release.resolve();
        write.mockRestore();
        http.mockRestore();
      }
    }
  );

  it.each([
    null,
    {},
    { coinDenom: "BAD", coinMinimalDenom: "bad", coinDecimals: "18" },
    { coinDenom: "BAD", coinMinimalDenom: "bad", coinDecimals: -1 },
  ])(
    "malformed present stake currency %j is refused by producer and fresh recovery",
    async (stakeCurrency) => {
      const kv = new MemoryKVStore(
          "chains-service-malformed-" + JSON.stringify(stakeCurrency)
        ),
        service = makeService(entries(), kv),
        router = new TransportRouter(service);
      await router.send(new GetNetworkProjectionMsg());
      const good = repository("evm"),
        bad = { ...good, stakeCurrency },
        http = serve(bad);
      try {
        await expect(
          service.tryUpdateChainInfoFromRepo(good.chainId)
        ).rejects.toThrow();
      } finally {
        http.mockRestore();
      }
      const committed: any = await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY);
      committed.projection.repo = [bad];
      await kv.set(NetworkAuthority.SNAPSHOT_KV_KEY, committed);
      const fresh = makeService(entries(), kv);
      await expect(fresh.init()).rejects.toThrow(
        /Invalid durable network projection metadata/
      );
      await expect(
        new TransportRouter(fresh).send(new GetNetworkProjectionMsg())
      ).rejects.toThrow(/hydration failed|Invalid durable/);
    }
  );

  it.each(["missing-currencies", "wrong-version", "duplicate-identity"])(
    "%s durable metadata still fails closed",
    async (fault) => {
      const kv = new MemoryKVStore("chains-service-fence-" + fault),
        service = makeService(entries(), kv);
      await new TransportRouter(service).send(new GetNetworkProjectionMsg());
      const record: any = await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY),
        metadata = repository("evm");
      record.projection.repo = [metadata];
      if (fault === "missing-currencies")
        delete record.projection.repo[0].currencies;
      if (fault === "wrong-version") record.projection.version = 99;
      if (fault === "duplicate-identity") record.projection.repo.push(metadata);
      await kv.set(NetworkAuthority.SNAPSHOT_KV_KEY, record);
      await expect(makeService(entries(), kv).init()).rejects.toThrow(
        /Invalid durable|Duplicate durable/
      );
    }
  );
});
