import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { RecognizableChainFeatures } from "@keplr-wallet/chain-validator";
import { simpleFetch } from "@keplr-wallet/simple-fetch";
import { ChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { NetworkAuthority } from "../chains/authority";
import { addNetworkSurfacesSyncListener } from "../chains/network-surfaces-sync-fanout";
import { ChainsUpdateService } from "./service";
import { ChainsUIService } from "../chains-ui/service";

// Only public network transport is synthetic. The registry, persistence,
// authority FIFO, updater and projection publication run their production paths.
jest.mock("@keplr-wallet/simple-fetch", () => ({ simpleFetch: jest.fn() }));
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const cosmos = (chainId: string): ChainInfo => ({
  chainId,
  chainName: chainId,
  rpc: "https://rpc.example",
  rest: "https://rest.example",
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  features: [...RecognizableChainFeatures],
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const tick = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
class UpdateHarness extends ChainsUpdateService {
  public override updateChainInfo(chainId: string) {
    return super.updateChainInfo(chainId);
  }
}
class Harness extends ChainsService {
  repoResult = cosmos("cosmos-2");
  repoGate: Promise<void> = Promise.resolve();
  protected override async fetchFromRepo(): Promise<ChainInfo> {
    await this.repoGate;
    return this.repoResult;
  }
}
async function setup(kv = new MemoryKVStore("R1-B"), initialize = true) {
  const service = new Harness(
    kv,
    {
      kvStore: new MemoryKVStore("R1-B-migration"),
      updaterKVStore: new MemoryKVStore("R1-B-updater"),
    },
    [
      cosmos("cosmos-1"),
      cosmos("osmosis-1"),
      { ...cosmos("disabled-1"), updateFromRepoDisabled: true },
    ],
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
  if (initialize) await service.getNetworkProjection();
  return { service, kv };
}
function status(network = "cosmos-2") {
  jest.mocked(simpleFetch).mockImplementation(async (_url, path) => {
    if (path !== "/status") throw new Error(`unexpected probe ${path}`);
    return { data: { node_info: { network } } } as never;
  });
}

describe("actual updater projection invalidation and durable coherence", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });
  it("endpoint set invalidates with durable configGeneration, independent of selection revision; restart and select preserve it", async () => {
    const { service, kv } = await setup();
    const before = await service.getNetworkProjection();
    const events: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((event) => events.push(event));
    try {
      await service.setEndpoint("cosmos-1", { rpc: "https://custom.example" });
      const after = await service.getNetworkProjection();
      expect(after.selection).toEqual(before.selection);
      expect(after.configGeneration).toBe(before.configGeneration + 1);
      expect(events).toEqual([
        {
          type: "network-surfaces-sync",
          ...after.selection,
          configGeneration: after.configGeneration,
        },
      ]);
      // Full record, not just selection fields: one commit owns every projection input.
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toEqual({
        ...after.selection,
        projection: {
          version: 1,
          configGeneration: 1,
          suggested: [],
          repo: [],
          updated: [],
          endpoints: [{ chainId: "cosmos-1", rpc: "https://custom.example" }],
        },
      });
      await service.selectChainWithAck("osmosis-1");
      const selected = await service.getNetworkProjection();
      expect(selected.configGeneration).toBe(after.configGeneration);
      const restarted = (await setup(kv, false)).service;
      await restarted.init();
      expect(await restarted.getNetworkProjection()).toEqual(selected);
    } finally {
      off();
    }
  });
  it("endpoint reset invalidates once; absent reset and identical writes are side-effect-free no-ops", async () => {
    const { service, kv } = await setup();
    await service.setEndpoint("cosmos-1", { rpc: "https://custom.example" });
    const events: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((event) => events.push(event));
    try {
      await service.clearEndpoint("cosmos-1");
      expect(events).toHaveLength(1);
      const before = await service.getNetworkProjection();
      const save = jest.spyOn(kv, "set");
      await service.clearEndpoint("cosmos-1");
      await service.clearAllEndpoints();
      expect(save).not.toHaveBeenCalled();
      expect(await service.getNetworkProjection()).toEqual(before);
      expect(events).toHaveLength(1);
    } finally {
      off();
    }
  });
  it.each(["set", "reset"])(
    "%s durable writes survive actual throwing publication observers",
    async (operation) => {
      const { service, kv } = await setup();
      if (operation === "reset")
        await service.setEndpoint("cosmos-1", {
          rpc: "https://custom.example",
        });
      const warn = jest
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const off = addNetworkSurfacesSyncListener(() => {
        throw new Error("fanout observer");
      });
      try {
        await expect(
          operation === "set"
            ? service.setEndpoint("cosmos-1", { rpc: "https://next.example" })
            : service.clearEndpoint("cosmos-1")
        ).resolves.toBeUndefined();
        const after = await service.getNetworkProjection();
        expect(warn).toHaveBeenCalled();
        const restart = (await setup(kv, false)).service;
        await restart.init();
        expect(await restart.getNetworkProjection()).toEqual(after);
      } finally {
        off();
      }
    }
  );
  it("disabled updater no-op proves unchanged state/no invalidation rather than synthetic notification", async () => {
    const { service, kv } = await setup();
    const ui = new ChainsUIService(
      new MemoryKVStore("R1-B-ui"),
      service,
      {} as ConstructorParameters<typeof ChainsUIService>[2]
    );
    const updater = new UpdateHarness(
      new MemoryKVStore("R1-B-loop"),
      service,
      ui,
      true
    );
    const before = await service.getNetworkProjection();
    const save = jest.spyOn(kv, "set");
    const events: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((event) => events.push(event));
    try {
      await expect(updater.updateChainInfo("disabled-1")).resolves.toBe(false);
      const disabledBefore = await service.getNetworkProjection();
      await expect(
        service.tryUpdateChainInfoFromRepo("disabled-1")
      ).resolves.toBe(false);
      await expect(
        service.tryUpdateChainInfoFromRpcOrRest("disabled-1")
      ).resolves.toBe(false);
      expect(await service.getNetworkProjection()).toEqual(disabledBefore);
      expect(save).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(disabledBefore.selection.revision).toBeGreaterThanOrEqual(
        before.selection.revision
      );
    } finally {
      off();
    }
  });
  it("R1-04 canonical repo replacement aligns selection in the same durable envelope and publishes a usable registry", async () => {
    const { service, kv } = await setup();
    const observed: Promise<unknown>[] = [];
    const off = addNetworkSurfacesSyncListener(() =>
      observed.push(service.getNetworkProjection())
    );
    try {
      await expect(
        service.tryUpdateChainInfoFromRepo("cosmos-1")
      ).resolves.toBe(true);
      const after = await service.getNetworkProjection();
      expect(after.selection).toEqual({ chainId: "cosmos-2", revision: 2 });
      expect(
        after.modularChainInfos.some((entry) => entry.chainId === "cosmos-2")
      ).toBe(true);
      expect(await Promise.all(observed)).toEqual([after]);
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toEqual({
        ...after.selection,
        projection: {
          version: 1,
          configGeneration: 1,
          suggested: [],
          repo: [service.repoResult],
          updated: [],
          endpoints: [],
        },
      });
    } finally {
      off();
    }
  });
  it("stale repo probe after unrelated select never reselects its old network", async () => {
    const { service } = await setup();
    const gate = deferred();
    service.repoGate = gate.promise;
    const update = service.tryUpdateChainInfoFromRepo("cosmos-1");
    await tick();
    await service.selectChainWithAck("osmosis-1");
    gate.resolve();
    await expect(update).resolves.toBe(true);
    expect((await service.getNetworkProjection()).selection).toEqual({
      chainId: "osmosis-1",
      revision: 2,
    });
  });
  it("endpoint change during probe rejects the stale observation without reusing old RPC configuration", async () => {
    const { service } = await setup();
    const gate = deferred();
    service.repoGate = gate.promise;
    const update = service.tryUpdateChainInfoFromRepo("cosmos-1");
    await tick();
    await service.setEndpoint("cosmos-1", { rpc: "https://new.example" });
    const before = await service.getNetworkProjection();
    gate.resolve();
    await expect(update).resolves.toBe(false);
    expect(await service.getNetworkProjection()).toEqual(before);
  });
  it.each([
    "endpoints/endpoints",
    "repoChainInfo/chainInfos",
    "updatedChainInfo/chainInfos",
    "suggestedChainInfo/chainInfos",
    NetworkAuthority.SNAPSHOT_KV_KEY,
  ])(
    "faulted %s save keeps coherent old memory and authoritative restart despite poisoned mirrors",
    async (edge) => {
      const { service, kv } = await setup();
      const before = await service.getNetworkProjection();
      status();
      const save = kv.set.bind(kv);
      jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
        if (key === edge) throw new Error("injected save failure");
        return save(key, value);
      });
      const operation = edge.startsWith("repo")
        ? service.tryUpdateChainInfoFromRepo("cosmos-1")
        : edge.startsWith("updated")
        ? service.tryUpdateChainInfoFromRpcOrRest("cosmos-1")
        : edge.startsWith("suggested")
        ? service.addSuggestedChainInfo(cosmos("custom-1"))
        : service.setEndpoint("cosmos-1", { rpc: "https://failed.example" });
      await expect(operation).rejects.toThrow("injected save failure");
      expect(await service.getNetworkProjection()).toEqual(before);
      jest.restoreAllMocks();
      // Even corrupt or stale staging writes must not be read once an envelope exists.
      await kv.set("repoChainInfo/chainInfos", [cosmos("cosmos-99")]);
      await kv.set("endpoints/endpoints", [
        { chainId: "cosmos-1", rpc: "https://poison.example" },
      ]);
      const restarted = (await setup(kv, false)).service;
      await restarted.init();
      expect(await restarted.getNetworkProjection()).toEqual(before);
    }
  );
  it.each(["repo", "rpc", "add", "remove"])(
    "final envelope failure after %s staging is recoverable and publishes nothing",
    async (kind) => {
      const { service, kv } = await setup();
      if (kind === "remove")
        await service.addSuggestedChainInfo(cosmos("custom-1"));
      const before = await service.getNetworkProjection();
      status();
      const save = kv.set.bind(kv);
      jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
        if (key === NetworkAuthority.SNAPSHOT_KV_KEY)
          throw new Error("envelope save failure");
        return save(key, value);
      });
      const events: unknown[] = [];
      const off = addNetworkSurfacesSyncListener((event) => events.push(event));
      try {
        const operation =
          kind === "repo"
            ? service.tryUpdateChainInfoFromRepo("cosmos-1")
            : kind === "rpc"
            ? service.tryUpdateChainInfoFromRpcOrRest("cosmos-1")
            : kind === "add"
            ? service.addSuggestedChainInfo(cosmos("custom-1"))
            : service.removeSuggestedChainInfo("custom-1");
        await expect(operation).rejects.toThrow("envelope save failure");
        expect(await service.getNetworkProjection()).toEqual(before);
        expect(events).toEqual([]);
        jest.restoreAllMocks();
        const restarted = (await setup(kv, false)).service;
        await restarted.init();
        expect(await restarted.getNetworkProjection()).toEqual(before);
      } finally {
        off();
      }
    }
  );
  it("FIFO stalls readers/select/endpoint writes until repo registry and selection commit together, without recursive enqueue", async () => {
    const { service, kv } = await setup();
    const entered = deferred(),
      release = deferred();
    const save = kv.set.bind(kv);
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === NetworkAuthority.SNAPSHOT_KV_KEY) {
        entered.resolve();
        await release.promise;
      }
      return save(key, value);
    });
    const update = service.tryUpdateChainInfoFromRepo("cosmos-1");
    await entered.promise;
    let readDone = false;
    const read = service.getNetworkProjection().then((projection) => {
      readDone = true;
      return projection;
    });
    const select = service.selectChainWithAck("osmosis-1");
    const endpoint = service.setEndpoint("cosmos-2", {
      rpc: "https://fifo.example",
    });
    await tick();
    expect(readDone).toBe(false);
    expect(service.getChainInfoOrThrow("cosmos-1").chainId).toBe("cosmos-1");
    release.resolve();
    await update;
    expect((await read).selection).toEqual({
      chainId: "cosmos-2",
      revision: 2,
    });
    await select;
    await endpoint;
    expect((await service.getNetworkProjection()).selection).toEqual({
      chainId: "osmosis-1",
      revision: 3,
    });
  });
  it.each([
    "endpoints/endpoints",
    "repoChainInfo/chainInfos",
    "updatedChainInfo/chainInfos",
  ])(
    "R1-06 committed removal invalidates despite %s cleanup/observer failures; retry and re-add/restart cannot revive old overrides",
    async (cleanupEdge) => {
      const { service, kv } = await setup();
      await service.addSuggestedChainInfo(cosmos("custom-1"));
      await service.setEndpoint("custom-1", {
        rpc: "https://obsolete.example",
      });
      service.repoResult = cosmos("custom-2");
      await service.tryUpdateChainInfoFromRepo("custom-1");
      status("custom-3");
      await service.tryUpdateChainInfoFromRpcOrRest("custom-2");
      const old = await service.getNetworkProjection();
      service.addChainRemovedHandler(() => {
        throw new Error("auxiliary observer");
      });
      jest.spyOn(console, "warn").mockImplementation(() => undefined);
      const save = kv.set.bind(kv);
      jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
        if (key === cleanupEdge) throw new Error("auxiliary cleanup failure");
        return save(key, value);
      });
      const events: unknown[] = [];
      const off = addNetworkSurfacesSyncListener((event) => events.push(event));
      try {
        await expect(
          service.removeSuggestedChainInfo("custom-1")
        ).resolves.toEqual({ committed: true, cleanupPending: true });
        const after = await service.getNetworkProjection();
        expect(after.selection).toEqual(old.selection);
        expect(
          after.modularChainInfos.some((entry) => entry.chainId === "custom-1")
        ).toBe(false);
        expect(events).toHaveLength(1);
        if (cleanupEdge === "endpoints/endpoints")
          expect(await kv.get(cleanupEdge)).toEqual([
            { chainId: "custom-1", rpc: "https://obsolete.example" },
          ]);
        else expect(await kv.get(cleanupEdge)).toHaveLength(1);
        jest.restoreAllMocks();
        const restart = (await setup(kv, false)).service;
        await restart.init();
        expect(await restart.getNetworkProjection()).toEqual(after);
        await expect(restart.retryProjectionCleanup()).resolves.toEqual({
          committed: true,
          cleanupPending: false,
        });
        await restart.addSuggestedChainInfo(cosmos("custom-1"));
        expect(restart.getChainInfoOrThrow("custom-1").rpc).toBe(
          "https://rpc.example"
        );
        const again = (await setup(kv, false)).service;
        await again.init();
        expect(again.getChainInfoOrThrow("custom-1").rpc).toBe(
          "https://rpc.example"
        );
        await expect(
          again.removeSuggestedChainInfo("cosmos-1")
        ).rejects.toThrow("currently selected");
      } finally {
        off();
      }
    }
  );
  it.each([
    null,
    { version: 1 },
    {
      version: 1,
      configGeneration: -1,
      suggested: [],
      repo: [],
      updated: [],
      endpoints: [],
    },
  ])("invalid persisted envelope %j fails closed", async (projection) => {
    const kv = new MemoryKVStore("R1-B-invalid");
    await kv.set(NetworkAuthority.SNAPSHOT_KV_KEY, {
      chainId: "cosmos-1",
      revision: 1,
      projection,
    });
    const service = (await setup(kv, false)).service;
    await expect(service.getNetworkProjection()).rejects.toThrow(
      "Invalid durable network projection"
    );
  });
  it("selected suggested canonical identity is protected by single and bulk removal", async () => {
    const { service } = await setup();
    await service.addSuggestedChainInfo(cosmos("custom-1"));
    await service.selectChainWithAck("custom-1");
    service.repoResult = cosmos("custom-2");
    await service.tryUpdateChainInfoFromRepo("custom-1");
    const before = await service.getNetworkProjection();
    expect(before.selection.chainId).toBe("custom-2");
    await expect(service.removeSuggestedChainInfo("custom-1")).rejects.toThrow(
      "currently selected"
    );
    await expect(service.clearAllSuggestedChainInfos()).rejects.toThrow(
      "selected chain"
    );
    expect(await service.getNetworkProjection()).toEqual(before);
  });
  it("legacy component state migrates into one envelope and selection repair without losing endpoint configuration", async () => {
    const kv = new MemoryKVStore("R1-B-legacy");
    await kv.set("migration/v1", true);
    await kv.set(NetworkAuthority.SNAPSHOT_KV_KEY, {
      chainId: "cosmos-1",
      revision: 7,
    });
    await kv.set("repoChainInfo/chainInfos", [cosmos("cosmos-2")]);
    await kv.set("suggestedChainInfo/chainInfos", [cosmos("custom-1")]);
    await kv.set("endpoints/endpoints", [
      { chainId: "cosmos-1", rpc: "https://legacy.example" },
    ]);
    const service = (await setup(kv, false)).service;
    await service.init();
    const projection = await service.getNetworkProjection();
    expect(projection.selection).toEqual({ chainId: "cosmos-2", revision: 8 });
    expect(projection.configGeneration).toBe(0);
    expect(service.getChainInfoOrThrow("cosmos-2").rpc).toBe(
      "https://legacy.example"
    );
    expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toEqual({
      ...projection.selection,
      projection: {
        version: 1,
        configGeneration: 0,
        suggested: [cosmos("custom-1")],
        repo: [cosmos("cosmos-2")],
        updated: [],
        endpoints: [{ chainId: "cosmos-1", rpc: "https://legacy.example" }],
      },
    });
    const restarted = (await setup(kv, false)).service;
    await restarted.init();
    expect(await restarted.getNetworkProjection()).toEqual(projection);
  });
  it("registry removal staging failure leaves old registry and selection unchanged", async () => {
    const { service, kv } = await setup();
    await service.addSuggestedChainInfo(cosmos("custom-1"));
    const before = await service.getNetworkProjection();
    const save = kv.set.bind(kv);
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === "suggestedChainInfo/chainInfos")
        throw new Error("registry save failure");
      return save(key, value);
    });
    await expect(service.removeSuggestedChainInfo("custom-1")).rejects.toThrow(
      "registry save failure"
    );
    expect(await service.getNetworkProjection()).toEqual(before);
    jest.restoreAllMocks();
    const restart = (await setup(kv, false)).service;
    await restart.init();
    expect(await restart.getNetworkProjection()).toEqual(before);
  });
  it("unchanged valid legacy selection must durably migrate before ready; failure/retry is silent and preserves revision", async () => {
    const kv = new MemoryKVStore("R1-B-legacy-same");
    await kv.set("migration/v1", true);
    const selection = { chainId: "cosmos-1", revision: 7 };
    await kv.set(NetworkAuthority.SNAPSHOT_KV_KEY, selection);
    const service = (await setup(kv, false)).service;
    await service.init();
    const save = kv.set.bind(kv);
    const failure = jest
      .spyOn(kv, "set")
      .mockImplementation(async (key, value) => {
        if (key === NetworkAuthority.SNAPSHOT_KV_KEY)
          throw new Error("baseline envelope failure");
        return save(key, value);
      });
    const events: unknown[] = [];
    const off = addNetworkSurfacesSyncListener((event) => events.push(event));
    try {
      await expect(service.getNetworkProjection()).rejects.toThrow(
        "baseline envelope failure"
      );
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toEqual(selection);
      expect(events).toEqual([]);
      failure.mockRestore();
      const before = await service.getNetworkProjection();
      expect(before.selection).toEqual(selection);
      expect(events).toEqual([]);
      expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toEqual({
        ...selection,
        projection: {
          version: 1,
          configGeneration: 0,
          suggested: [],
          repo: [],
          updated: [],
          endpoints: [],
        },
      });
      const rejectFinal = jest
        .spyOn(kv, "set")
        .mockImplementation(async (key, value) => {
          if (key === NetworkAuthority.SNAPSHOT_KV_KEY)
            throw new Error("mutation envelope failure");
          return save(key, value);
        });
      await expect(
        service.setEndpoint("cosmos-1", {
          rpc: "https://failed-legacy.example",
        })
      ).rejects.toThrow("mutation envelope failure");
      expect(events).toEqual([]);
      expect(await service.getNetworkProjection()).toEqual(before);
      rejectFinal.mockRestore();
      const restarted = (await setup(kv, false)).service;
      await restarted.init();
      expect(await restarted.getNetworkProjection()).toEqual(before);
    } finally {
      off();
    }
  });
});
