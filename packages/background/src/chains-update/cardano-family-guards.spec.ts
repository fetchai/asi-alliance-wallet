import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address, ChainIdHelper } from "@keplr-wallet/cosmos";
import { RecognizableChainFeatures } from "@keplr-wallet/chain-validator";
import { simpleFetch } from "@keplr-wallet/simple-fetch";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { runInAction } from "mobx";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { ChainsUpdateService } from "./service";

jest.mock("@keplr-wallet/simple-fetch", () => ({ simpleFetch: jest.fn() }));
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const cosmos = (
  chainId: string,
  extra: Partial<ChainInfo> = {}
): ChainInfo => ({
  chainId,
  chainName: chainId,
  rpc: `https://${chainId.replace(/:/g, "-")}.rpc.invalid.example`,
  rest: `https://${chainId.replace(/:/g, "-")}.rest.invalid.example`,
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  features: RecognizableChainFeatures.filter((f) => f !== "ibc-transfer"),
  ...extra,
});
const cardanoIds = ["mainnet", "preview", "preprod", "sanchonet"].map(
  (network) => `cardano-${network}`
);
class UpdateHarness extends ChainsUpdateService {
  public override updateChainInfo(id: string) {
    return super.updateChainInfo(id);
  }
  attempted(id: string) {
    return this.lastUpdateStartTimeMap.has(id);
  }
}
class EnabledHarness extends ChainsUIService {
  seed(ids: string[]) {
    runInAction(() => this.enabledChainIdentifiersMap.set("public-vault", ids));
  }
}
class RegistryHarness extends ChainsService {
  replaceCosmosMetadata(info: ChainInfo) {
    runInAction(() => {
      this.embedChainInfos = this.embedChainInfos.map((entry) =>
        entry.chainId === info.chainId ? info : entry
      );
      this.modularChainInfos = this.modularChainInfos.map((entry) =>
        entry.chainId === info.chainId ? { ...entry, cosmos: info } : entry
      );
    });
  }
}
const drain = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function setup(disableUpdateLoop = true) {
  const infos = [
    cosmos("cosmos-1"),
    cosmos("evm-cosmos-1", {
      stakeCurrency: { ...currency, coinDecimals: 18 },
      currencies: [{ ...currency, coinDecimals: 18 }],
      feeCurrencies: [{ ...currency, coinDecimals: 18 }],
      evm: { chainId: 2, rpc: "https://hybrid.evm.invalid.example" },
    }),
    cosmos("eip155:1", {
      bip44: { coinType: 60 },
      stakeCurrency: { ...currency, coinDecimals: 18 },
      currencies: [{ ...currency, coinDecimals: 18 }],
      feeCurrencies: [{ ...currency, coinDecimals: 18 }],
      evm: { chainId: 1, rpc: "https://only.evm.invalid.example" },
    }),
    ...cardanoIds.map((id) => cosmos(id, { features: ["cardano"] })),
    cosmos("cardano-unflagged"),
    cosmos("invalid-cardano", { features: ["cardano"] }),
    { ...cosmos("disabled-1"), updateFromRepoDisabled: true },
    cosmos("not-enabled-1"),
  ];
  const bitcoin: ModularChainInfo = {
    chainId: "bip122:public",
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
  const chains = new RegistryHarness(
    new MemoryKVStore("chain-update-chains"),
    {
      kvStore: new MemoryKVStore("chain-update-migration"),
      updaterKVStore: new MemoryKVStore("chain-update-update"),
    },
    [...infos, bitcoin],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    {} as ConstructorParameters<typeof ChainsService>[5],
    { dispatchEvent: jest.fn() } as unknown as ConstructorParameters<
      typeof ChainsService
    >[6],
    undefined
  );
  const ui = new EnabledHarness(new MemoryKVStore("chain-update-ui"), chains, {
    getVaults: () => [{ id: "public-vault" }],
    getVault: (_type: string, id: string) =>
      id === "public-vault" ? { id } : undefined,
  } as unknown as ConstructorParameters<typeof ChainsUIService>[2]);
  ui.seed([
    "cosmos",
    "evm-cosmos",
    "eip155:1",
    ...cardanoIds,
    "cardano-unflagged",
    "invalid-cardano",
    "missing",
  ]);
  const service = new UpdateHarness(
    new MemoryKVStore("chain-update-schedule"),
    chains,
    ui,
    disableUpdateLoop
  );
  const repo = jest.spyOn(chains, "tryUpdateChainInfoFromRepo");
  const rpc = jest.spyOn(chains, "tryUpdateChainInfoFromRpcOrRest");
  jest.mocked(simpleFetch).mockImplementation(async (url, path) => {
    if (String(url).startsWith("https://raw.githubusercontent.com/")) {
      const identifier = String(url).split("/").pop()?.replace(".json", "");
      const info = infos.find(
        (entry) => ChainIdHelper.parse(entry.chainId).identifier === identifier
      );
      if (!info) throw new Error(`Unexpected repo request ${url}`);
      return { status: 200, data: info } as never;
    }
    if (path === "/status") {
      const info = infos.find((entry) => entry.rpc === url);
      if (!info) throw new Error(`Unexpected RPC request ${url}`);
      return {
        status: 200,
        data: { node_info: { network: info.chainId } },
      } as never;
    }
    if (path === "/ibc/apps/transfer/v1/params") {
      return {
        status: 200,
        data: { params: { receive_enabled: true, send_enabled: true } },
      } as never;
    }
    throw new Error(`Unexpected transport ${url} ${path}`);
  });
  return { chains, ui, service, repo, rpc, infos };
}
function expectOnlySupportedIO(f: ReturnType<typeof setup>) {
  for (const [id] of [...f.repo.mock.calls, ...f.rpc.mock.calls]) {
    expect(f.chains.resolveRegisteredChainFamily(id)?.family).toMatch(
      /^(cosmos|evm)$/
    );
  }
  for (const args of jest.mocked(simpleFetch).mock.calls) {
    expect(String(args[0])).not.toMatch(/cardano|missing|bip122/);
  }
}
describe("actual ChainsUpdateService exact family boundary", () => {
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });
  it.each(cardanoIds)(
    "direct %s never enters repository/RPC/REST or throttle state",
    async (id) => {
      const f = setup();
      await expect(f.service.updateChainInfo(id)).resolves.toBe(false);
      expect(f.repo).not.toHaveBeenCalled();
      expect(f.rpc).not.toHaveBeenCalled();
      expect(simpleFetch).not.toHaveBeenCalled();
      expect(f.service.attempted(id)).toBe(false);
    }
  );
  it.each([
    "missing",
    "cosmos-2",
    "cosmos",
    "cardano-unknown",
    "cardano-unflagged",
    "invalid-cardano",
    "bip122:public",
  ])("rejects unknown or non-updatable direct ID %s", async (id) => {
    const f = setup();
    await expect(f.service.updateChainInfo(id)).resolves.toBe(false);
    expect(f.repo).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
    expect(simpleFetch).not.toHaveBeenCalled();
  });
  it("refuses ambiguous identifiers and malformed module metadata", async () => {
    const f = setup();
    const valid = f.chains.getModularChainInfoOrThrow("cosmos-1");
    if (!("cosmos" in valid)) throw new Error("Expected Cosmos fixture");
    for (const registry of [
      [valid, valid],
      [valid, { ...valid, chainId: "cosmos-2" }],
      [{ ...valid, cosmos: cosmos("cosmos-2") }],
      [{ ...valid, bitcoin: { chainId: "cosmos-1" } }],
      [{ ...valid, cosmos: null } as unknown as ModularChainInfo],
    ]) {
      jest.spyOn(f.chains, "getModularChainInfos").mockReturnValue(registry);
      await expect(f.service.updateChainInfo("cosmos-1")).resolves.toBe(false);
    }
    expect(simpleFetch).not.toHaveBeenCalled();
    expect(f.repo).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("actual Cosmos and EVM hybrid probe RPC/REST; EVM-only keeps repo-only behavior", async () => {
    const f = setup();
    for (const id of ["cosmos-1", "evm-cosmos-1", "eip155:1"]) {
      await expect(f.service.updateChainInfo(id)).resolves.toBe(true);
    }
    const calls = jest.mocked(simpleFetch).mock.calls;
    for (const id of ["cosmos-1", "evm-cosmos-1"]) {
      expect(calls).toEqual(
        expect.arrayContaining([
          [f.chains.getChainInfoOrThrow(id).rpc, "/status"],
          [
            f.chains.getChainInfoOrThrow(id).rest,
            "/ibc/apps/transfer/v1/params",
            expect.any(Object),
          ],
        ])
      );
      expect(f.chains.getChainInfoOrThrow(id).features).toContain(
        "ibc-transfer"
      );
    }
    expect(
      calls.some(([url]) => String(url).includes("/evm/eip155:1.json"))
    ).toBe(true);
    expect(
      calls.some(([url, path]) => String(url).includes("eip155:1.rpc") && path)
    ).toBe(false);
    expectOnlySupportedIO(f);
  });
  it("all-updates exclude unsupported families before dispatch", async () => {
    const f = setup();
    const dispatch = jest.spyOn(f.service, "updateChainInfo");
    await expect(f.service.tryUpdateAllChainInfos()).resolves.toBe(true);
    expect(dispatch.mock.calls.map(([id]) => id)).toEqual([
      "cosmos-1",
      "evm-cosmos-1",
      "eip155:1",
      "disabled-1",
      "not-enabled-1",
    ]);
    expectOnlySupportedIO(f);
  });
  it("enabled identifiers resolve to full exact IDs and keep disabled networks excluded", async () => {
    const f = setup();
    const before = [...f.ui.allEnabledChainIdentifiers];
    await expect(f.service.tryUpdateEnabledChainInfos()).resolves.toBe(true);
    expect(f.repo.mock.calls.map(([id]) => id)).toEqual([
      "cosmos-1",
      "evm-cosmos-1",
      "eip155:1",
    ]);
    expect(f.ui.allEnabledChainIdentifiers).toEqual(before);
    expectOnlySupportedIO(f);
  });
  it("scheduled startup/all and delayed enabled loops use the guarded actual service", async () => {
    jest.useFakeTimers();
    const f = setup(false);
    const dispatch = jest.spyOn(f.service, "updateChainInfo");
    await f.service.init();
    await drain();
    expect(dispatch.mock.calls.map(([id]) => id)).toEqual([
      "cosmos-1",
      "evm-cosmos-1",
      "eip155:1",
      "disabled-1",
      "not-enabled-1",
    ]);
    dispatch.mockClear();
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(dispatch.mock.calls.map(([id]) => id)).toEqual([
      "cosmos-1",
      "evm-cosmos-1",
      "eip155:1",
    ]);
    await jest.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    expect(dispatch.mock.calls.some(([id]) => id === "not-enabled-1")).toBe(
      true
    );
    expectOnlySupportedIO(f);
  });
  it("init suggestion/removal callbacks also reject Cardano and removed IDs", async () => {
    const f = setup();
    const suggested = jest.spyOn(f.chains, "addChainSuggestedHandler");
    const removed = jest.spyOn(f.chains, "addChainRemovedHandler");
    await f.service.init();
    const info = f.chains.getChainInfoOrThrow("cardano-preview");
    await suggested.mock.calls[0][0](info);
    removed.mock.calls[0][0](info);
    removed.mock.calls[0][0](cosmos("removed-1"));
    await drain();
    expect(simpleFetch).not.toHaveBeenCalled();
    expect(f.repo).not.toHaveBeenCalled();
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("disabled repo and five-minute throttling semantics remain", async () => {
    const f = setup();
    await expect(f.service.updateChainInfo("disabled-1")).resolves.toBe(false);
    expect(f.repo).not.toHaveBeenCalled();
    expect(simpleFetch).not.toHaveBeenCalled();
    await f.service.updateChainInfo("cosmos-1");
    const count = jest.mocked(simpleFetch).mock.calls.length;
    await expect(f.service.updateChainInfo("cosmos-1")).resolves.toBe(false);
    expect(simpleFetch).toHaveBeenCalledTimes(count);
  });
  it("registry family changes during repo I/O are rechecked before RPC/REST", async () => {
    const f = setup();
    jest.mocked(simpleFetch).mockImplementationOnce(async () => {
      f.chains.replaceCosmosMetadata(
        cosmos("cosmos-1", { features: ["cardano"] })
      );
      return { status: 200, data: f.infos[0] } as never;
    });
    await expect(f.service.updateChainInfo("cosmos-1")).resolves.toBe(true);
    expect(f.rpc).not.toHaveBeenCalled();
    expect(simpleFetch).toHaveBeenCalledTimes(1);
    expect(f.chains.resolveRegisteredChainFamily("cosmos-1")).toBeUndefined();
  });
  it("valid repository canonical revision still reaches RPC/REST", async () => {
    const f = setup();
    f.infos[0] = cosmos("cosmos-2");
    await expect(f.service.updateChainInfo("cosmos-1")).resolves.toBe(true);
    expect(f.rpc).toHaveBeenCalledWith("cosmos-2");
    expect(simpleFetch).toHaveBeenCalledWith(f.infos[0].rpc, "/status");
  });
  it("repository failure still permits supported RPC/REST fallback", async () => {
    const f = setup();
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    jest
      .mocked(simpleFetch)
      .mockRejectedValueOnce(new Error("public repo failure"));
    await expect(f.service.updateChainInfo("cosmos-1")).resolves.toBe(true);
    expect(f.rpc).toHaveBeenCalledWith("cosmos-1");
    expect(simpleFetch).toHaveBeenCalledWith(f.infos[0].rpc, "/status");
  });
});
