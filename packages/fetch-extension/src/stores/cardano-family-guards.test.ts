// Query-family guard spec, run in the fetch-extension Node suite
// (packages/fetch-extension/src/stores): the tested createRootQueriesStore
// is declared here and both @keplr-wallet/stores and
// @keplr-wallet/stores-etc are declared dependencies. Every stores symbol is
// imported through the installed package entry so this spec and ./root.tsx
// resolve the SAME compiled modules (single module identity for spies,
// proxies and instanceof checks).
import { MemoryKVStore } from "@keplr-wallet/common";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import {
  ChainStore,
  CosmosQueries,
  CosmosQueriesImpl,
  CosmwasmQueries,
  createQueriesSetBase,
  EvmQueries,
  FNSQueries,
  ICNSQueries,
  OsmosisQueries,
  QueriesStore,
  QuerySharedContext,
  SecretQueries,
} from "@keplr-wallet/stores";
import { KeplrETCQueries } from "@keplr-wallet/stores-etc";
import http from "http";
import https from "https";

// Keep query implementations real; count construction through transparent proxies.
const mockAllocations: string[] = [];
const mockQueryAllocations: string[] = [];
jest.mock("@keplr-wallet/stores/build/common/query/query", () => {
  const actual = jest.requireActual<
    typeof import("@keplr-wallet/stores/build/common/query/query")
  >("@keplr-wallet/stores/build/common/query/query");
  return {
    ...actual,
    ObservableQuery: new Proxy(actual.ObservableQuery, {
      construct(target, args, newTarget) {
        if (newTarget.name !== "ObservableSimpleQuery")
          mockQueryAllocations.push(newTarget.name);
        return Reflect.construct(target, args, newTarget);
      },
    }),
  };
});
jest.mock("@keplr-wallet/stores/build/query/balances", () => {
  const actual = jest.requireActual<
    typeof import("@keplr-wallet/stores/build/query/balances")
  >("@keplr-wallet/stores/build/query/balances");
  return {
    ...actual,
    ObservableQueryBalances: new Proxy(actual.ObservableQueryBalances, {
      construct(target, args, newTarget) {
        mockAllocations.push("base balances");
        return Reflect.construct(target, args, newTarget);
      },
    }),
  };
});
jest.mock("@keplr-wallet/stores/build/query/cosmos/status", () => {
  const actual = jest.requireActual<
    typeof import("@keplr-wallet/stores/build/query/cosmos/status")
  >("@keplr-wallet/stores/build/query/cosmos/status");
  return {
    ...actual,
    ObservableQueryRPCStatus: new Proxy(actual.ObservableQueryRPCStatus, {
      construct(target, args, newTarget) {
        mockAllocations.push("RPC status");
        return Reflect.construct(target, args, newTarget);
      },
    }),
  };
});

// The production query factory is imported intact. Only unrelated root services
// and browser bootstrap dependencies are isolated from this Node runtime.
jest.mock("./chain", () => ({}));
jest.mock("../config", () => ({}));
jest.mock("../config.ui", () => ({
  EthereumEndpoint: "https://ethereum.invalid",
}));
jest.mock("./ui-config", () => ({}));
jest.mock("../analytics", () => ({}));
jest.mock("@keplr-wallet/stores-core", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/stores-ibc", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/stores-bitcoin", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/router-extension", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/hooks", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/analytics", () => ({}), { virtual: true });
jest.mock("@keplr-wallet/background", () => ({}), { virtual: true });
jest.mock("@utils/index", () => ({}), { virtual: true });

// The cast only silences the strict fixture-shape gap that the previous
// stores jest config (diagnostics off) never typechecked.
const cosmos = (
  chainId: string,
  features: NonNullable<ChainInfo["features"]> = [],
  evm?: ChainInfo["evm"]
): ModularChainInfo =>
  ({
    chainId,
    chainName: chainId,
    cosmos: {
      chainId,
      chainName: chainId,
      rpc: "https://rpc.invalid",
      rest: "https://rest.invalid",
      bip44: { coinType: 118 },
      bech32Config: {
        bech32PrefixAccAddr: "test",
        bech32PrefixAccPub: "testpub",
        bech32PrefixValAddr: "testvaloper",
        bech32PrefixValPub: "testvaloperpub",
        bech32PrefixConsAddr: "testvalcons",
        bech32PrefixConsPub: "testvalconspub",
      },
      currencies: [],
      feeCurrencies: [],
      features,
      evm,
    },
  } as unknown as ModularChainInfo);
const bitcoin: ModularChainInfo = {
  chainId: "bip122:000000000019d6689c085ae165831e93",
  chainName: "Bitcoin",
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId: "bip122:000000000019d6689c085ae165831e93",
    rpc: "https://rpc.invalid",
    rest: "https://rest.invalid",
    bip44: { coinType: 0 },
    currencies: [],
  },
};
const starknet: ModularChainInfo = {
  chainId: "starknet:SN_MAIN",
  chainName: "Starknet",
  starknet: {
    chainId: "starknet:SN_MAIN",
    rpc: "https://rpc.invalid",
    currencies: [],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
};

const runtime = () => {
  const secretUse = SecretQueries.use;
  const etcUse = KeplrETCQueries.use;
  const creators = [
    jest
      .spyOn(CosmosQueries, "use")
      .mockReturnValue(jest.fn(CosmosQueries.use())),
    jest
      .spyOn(CosmwasmQueries, "use")
      .mockReturnValue(jest.fn(CosmwasmQueries.use())),
    jest.spyOn(SecretQueries, "use").mockImplementation(
      (
        (original) => (options) =>
          jest.fn(original(options))
      )(secretUse)
    ),
    jest
      .spyOn(OsmosisQueries, "use")
      .mockReturnValue(jest.fn(OsmosisQueries.use())),
    jest.spyOn(KeplrETCQueries, "use").mockImplementation(
      (
        (original) => (options) =>
          jest.fn(original(options))
      )(etcUse)
    ),
    jest.spyOn(ICNSQueries, "use").mockReturnValue(jest.fn(ICNSQueries.use())),
    jest.spyOn(FNSQueries, "use").mockReturnValue(jest.fn(FNSQueries.use())),
    jest.spyOn(EvmQueries, "use").mockReturnValue(jest.fn(EvmQueries.use())),
  ];
  creators.forEach((creator) => creator.mockClear());
  // Import after browser stub; execute the actual exported root composition.
  Object.assign(globalThis, {
    browser: { windows: { getCurrent: async () => ({ id: 1 }) } },
  });
  const { createRootQueriesStore } =
    jest.requireActual<typeof import("./root")>("./root");
  return { createRootQueriesStore, creators };
};

beforeEach(() => {
  jest.spyOn(http, "request").mockImplementation(() => {
    throw new Error("Unexpected HTTP fetch");
  });
  jest.spyOn(https, "request").mockImplementation(() => {
    throw new Error("Unexpected HTTPS fetch");
  });
});
afterEach(() => {
  expect(http.request).not.toHaveBeenCalled();
  expect(https.request).not.toHaveBeenCalled();
  jest.restoreAllMocks();
  mockAllocations.length = 0;
  mockQueryAllocations.length = 0;
});

describe("production query family boundary", () => {
  it.each(["mainnet", "preview", "preprod", "sanchonet"])(
    "blocks registered Cardano %s before base and all eight real creators",
    (network) => {
      const { createRootQueriesStore, creators } = runtime();
      const chainId = `cardano-${network}`;
      const store = createRootQueriesStore(
        new MemoryKVStore("queries"),
        new ChainStore([cosmos(chainId, ["cardano"])])
      );
      mockAllocations.length = 0;
      expect(() => store.get(chainId)).toThrow("Cosmos queries unavailable");
      expect(mockAllocations).toEqual([]);
      expect(mockQueryAllocations).toEqual([]);
      for (const creator of creators) {
        expect(creator).toHaveBeenCalledTimes(1);
        expect(creator.mock.results[0].value).not.toHaveBeenCalled();
      }
    }
  );
  it.each([
    cosmos("cardano-preview"),
    cosmos("cardano-unknown", ["cardano"]),
    cosmos("cosmoshub-4", ["cardano"]),
  ])("rejects invalid registered family $chainId", (entry) => {
    const { createRootQueriesStore } = runtime();
    expect(() =>
      createRootQueriesStore(
        new MemoryKVStore("queries"),
        new ChainStore([entry])
      ).get(entry.chainId)
    ).toThrow("Cosmos queries unavailable");
    expect(mockAllocations).toEqual([]);
    expect(mockQueryAllocations).toEqual([]);
  });
  it("proves actual normalized registry lookup and refuses Cardano aliases/unregistered IDs", () => {
    const { createRootQueriesStore } = runtime();
    const chains = new ChainStore([
      cosmos("cardano-preview", ["cardano"]),
      cosmos("cosmoshub-4"),
      cosmos("fetchhub-4"),
      cosmos("eip155:1", [], { chainId: 1, rpc: "https://evm.invalid" }),
    ]);
    expect(chains.hasModularChain("cardano-preview-1")).toBe(true);
    expect(chains.getModularChain("cardano-preview-1").chainId).toBe(
      "cardano-preview"
    );
    const store = createRootQueriesStore(new MemoryKVStore("queries"), chains);
    expect(() => store.get("cardano-preview-1")).toThrow(
      "Cosmos queries unavailable"
    );
    expect(() => store.get("cardano-mainnet")).toThrow(
      "Unknown modular chain info"
    );
    expect(mockAllocations).toEqual([]);
    expect(mockQueryAllocations).toEqual([]);
    expect(chains.getModularChain("cosmoshub-99").chainId).toBe("cosmoshub-4");
    expect(store.get("cosmoshub-99").cosmos.queryAccount).toBeDefined();
  });
  it("defends direct base, Cosmos callback and constructor before RPC or balance mutation", () => {
    const chainId = "cardano-preview";
    const chains = new ChainStore([
      cosmos(chainId, ["cardano"]),
      cosmos("cosmoshub-4"),
      cosmos("fetchhub-4"),
      cosmos("eip155:1", [], { chainId: 1, rpc: "https://evm.invalid" }),
    ]);
    const context = new QuerySharedContext(new MemoryKVStore("queries"), {
      responseDebounceMs: 0,
    });
    const base = createQueriesSetBase(context, "cosmoshub-4", chains);
    mockAllocations.length = 0;
    const registry = jest.spyOn(base.queryBalances, "addBalanceRegistry");
    expect(() => createQueriesSetBase(context, chainId, chains)).toThrow(
      "Cosmos queries unavailable"
    );
    expect(() => CosmosQueries.use()(base, context, chainId, chains)).toThrow(
      "Cosmos queries unavailable"
    );
    expect(() => new CosmosQueriesImpl(base, context, chainId, chains)).toThrow(
      "Cosmos queries unavailable"
    );
    expect(mockAllocations).toEqual([]);
    expect(mockQueryAllocations).toEqual([]);
    expect(registry).not.toHaveBeenCalled();
  });
  it.each([
    cosmos("cosmoshub-4"),
    cosmos("eip155:1", [], { chainId: 1, rpc: "https://evm.invalid" }),
  ])("executes all eight original creators and caches $chainId", (entry) => {
    const { createRootQueriesStore, creators } = runtime();
    const store = createRootQueriesStore(
      new MemoryKVStore("queries"),
      new ChainStore([
        cosmos("fetchhub-4"),
        ...(entry.chainId === "eip155:1"
          ? []
          : [
              cosmos("eip155:1", [], {
                chainId: 1,
                rpc: "https://evm.invalid",
              }),
            ]),
        entry,
      ])
    );
    const queries = store.get(entry.chainId);
    expect(Object.keys(queries).sort()).toEqual(
      [
        "queryBalances",
        "cosmos",
        "cosmwasm",
        "secret",
        "osmosis",
        "keplrETC",
        "icns",
        "fns",
        "evm",
      ].sort()
    );
    expect(store.get(entry.chainId)).toBe(queries);
    expect(queries.cosmos).toBeInstanceOf(CosmosQueriesImpl);
    expect(queries.cosmos.queryAccount).toBeDefined();
    expect(queries.cosmos.queryDelegations).toBeDefined();
    expect(queries.cosmos.queryRPCStatus).toBeDefined();
    expect(
      mockAllocations.filter((name) => name === "base balances")
    ).toHaveLength(1);
    expect(
      mockAllocations.filter((name) => name === "RPC status").length
    ).toBeGreaterThanOrEqual(2);
    expect(mockQueryAllocations.length).toBeGreaterThan(0);
    for (const creator of creators)
      expect(creator.mock.results[0].value).toHaveBeenCalledTimes(1);
  });
  it.each([bitcoin, starknet])(
    "preserves upstream generic and Cosmos-factory behavior for $chainId",
    (entry) => {
      const chains = new ChainStore([entry]);
      const store = new QueriesStore(new MemoryKVStore("queries"), chains, {});
      expect(store.get(entry.chainId).queryBalances).toBeDefined();
      const { createRootQueriesStore } = runtime();
      // Existing eight-creator root is Cosmos based: its original first creator
      // rejects non-Cosmos modules through getChain; retain that behavior.
      expect(() =>
        createRootQueriesStore(new MemoryKVStore("root"), chains).get(
          entry.chainId
        )
      ).toThrow("Unknown chain info");
      expect(mockAllocations).toEqual([
        "base balances",
        "base balances",
        "RPC status",
      ]);
    }
  );
});
