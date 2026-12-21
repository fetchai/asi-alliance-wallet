import { webcrypto } from "crypto";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { simpleFetch } from "@keplr-wallet/simple-fetch";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { runInAction } from "mobx";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { VaultService } from "../vault/service";
import { ACTIVE_KEY } from "../vault/persistence";
import { TokenScan, TokenScanService } from "./service";

jest.mock("@keplr-wallet/simple-fetch", () => ({ simpleFetch: jest.fn() }));
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const cosmos = (
  chainId: string,
  features: string[] = [],
  evm = false
): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  rpc: `https://${chainId}.rpc.invalid.example`,
  rest: `https://${chainId}.rest.invalid.example`,
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  ...(evm ? { evm: { chainId: 1, rpc: "https://evm.invalid.example" } } : {}),
});
const bitcoin = (payment: string): ModularChainInfo => ({
  chainId: `bip122:public:${payment}`,
  chainName: `Bitcoin ${payment}`,
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId: "bip122:public",
    rpc: "https://btc.invalid.example",
    rest: "https://btc.invalid.example",
    bip44: { coinType: 0 },
    currencies: [currency],
  },
});
const starknet: ModularChainInfo = {
  chainId: "starknet:public",
  chainName: "Starknet",
  starknet: {
    chainId: "starknet:public",
    rpc: "https://stark.invalid.example",
    currencies: [{ ...currency, type: "erc20", contractAddress: "0x1" }],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
};
const networks = ["mainnet", "preview", "preprod", "sanchonet"];
const scan = (chainId: string): TokenScan => ({
  chainId,
  infos: [{ bech32Address: "public-address", assets: [{ amount: "7" }] }],
});
class ScanHarness extends TokenScanService {
  public override scanWithAllVaults(chainId: string) {
    return super.scanWithAllVaults(chainId);
  }
  public override calculateTokenScan(vaultId: string, chainId: string) {
    return super.calculateTokenScan(vaultId, chainId);
  }
  seed(vaultId: string, scans: TokenScan[]) {
    runInAction(() => this.vaultToMap.set(vaultId, scans));
  }
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
const drain = async () => {
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
};
function setup() {
  const chains = new ChainsService(
    new MemoryKVStore("token-scan-chains"),
    {
      kvStore: new MemoryKVStore("token-scan-migration"),
      updaterKVStore: new MemoryKVStore("token-scan-update"),
    },
    [
      cosmos("cosmos-1"),
      cosmos("eip155:1", [], true),
      cosmos("evm-cosmos-1", ["eth-address-gen"], true),
      ...networks.map((n) => cosmos(`cardano-${n}`, ["cardano"])),
      cosmos("cardano-unflagged"),
      cosmos("invalid-cardano", ["cardano"]),
      bitcoin("native-segwit"),
      bitcoin("taproot"),
      { ...bitcoin("taproot"), chainId: "cardano-reserved" },
      starknet,
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    {} as ConstructorParameters<typeof ChainsService>[5],
    { dispatchEvent: jest.fn() } as unknown as ConstructorParameters<
      typeof ChainsService
    >[6],
    undefined
  );
  let suggested!: (info: ChainInfo, options?: Record<string, unknown>) => void;
  jest
    .spyOn(chains, "addChainSuggestedHandler")
    .mockImplementation((handler) => {
      suggested = handler;
    });
  const keyRing = {
    keyRingStatus: "unlocked",
    selectedVaultId: "selected",
    getKeyInfos: jest.fn(() => [{ id: "other" }, { id: "selected" }]),
    getPubKey: jest.fn(async () => ({
      getEthAddress: () => new Uint8Array(20),
    })),
    needKeyCoinTypeFinalize: jest.fn(() => false),
  };
  const cosmosKeys = {
    getKey: jest.fn(async () => ({ bech32Address: "public-cosmos-address" })),
    computeNotFinalizedKeyAddresses: jest.fn(async () => [
      { bech32Address: "public-other-address", coinType: 118 },
    ]),
  };
  const starkKeys = {
    getStarknetKey: jest.fn(async () => ({ hexAddress: "0x123" })),
  };
  const bitcoinKeys = {
    getBitcoinKey: jest.fn(async (_vault: string, id: string) => ({
      address: id.endsWith("taproot") ? "public-taproot" : "public-segwit",
      paymentType: id.endsWith("taproot") ? "taproot" : "native-segwit",
    })),
  };
  const ui = {
    isEnabled: jest.fn(() => false),
    enableChain: jest.fn(async () => undefined),
  };
  const requester = { sendMessage: jest.fn(async () => undefined) };
  const vault = { addVaultRemovedHandler: jest.fn() };
  const service = new ScanHarness(
    new MemoryKVStore("token-scan-scans"),
    requester as unknown as ConstructorParameters<typeof TokenScanService>[1],
    chains,
    ui as unknown as ChainsUIService,
    vault as unknown as VaultService,
    keyRing as unknown as ConstructorParameters<typeof TokenScanService>[5],
    cosmosKeys as unknown as ConstructorParameters<typeof TokenScanService>[6],
    starkKeys as unknown as ConstructorParameters<typeof TokenScanService>[7],
    bitcoinKeys as unknown as ConstructorParameters<typeof TokenScanService>[8]
  );
  return {
    chains,
    keyRing,
    cosmosKeys,
    starkKeys,
    bitcoinKeys,
    ui,
    requester,
    service,
    suggest: (id: string, internal = false) =>
      suggested(chains.getChainInfoOrThrow(id), { isInternalMsg: internal }),
  };
}
beforeEach(() => {
  (simpleFetch as jest.Mock)
    .mockReset()
    .mockImplementation(async (url: string) => {
      if (url.includes("btc."))
        return {
          status: 200,
          data: {
            chain_stats: {
              funded_txo_sum: url.endsWith("taproot") ? 0 : 7,
              spent_txo_sum: 0,
            },
          },
        };
      if (url.includes("stark."))
        return { status: 200, data: { result: ["0x7", "0x0"] } };
      if (url.includes(".keplr.app/"))
        return { status: 200, data: { result: { tokenBalances: [] } } };
      if (url.includes("evm.")) return { status: 200, data: { result: "0x7" } };
      return {
        status: 200,
        data: { balances: [{ denom: "utest", amount: "7" }] },
      };
    });
});
afterEach(() => jest.restoreAllMocks());

describe("actual token scan registered-family boundary", () => {
  it.each(networks)(
    "%s cannot scan, derive, fetch, surface saved scans or continue suggestion",
    async (network) => {
      const f = setup();
      await f.service.init();
      const id = `cardano-${network}`;
      f.service.seed("selected", [scan(id)]);
      await f.service.scan("selected", id);
      await f.service.scanWithAllVaults(id);
      expect(
        await f.service.calculateTokenScan("selected", id)
      ).toBeUndefined();
      const allVaults = jest.spyOn(f.service, "scanWithAllVaults");
      f.suggest(id);
      await drain();
      expect(allVaults).not.toHaveBeenCalled();
      expect(f.service.getTokenScans("selected")).toEqual([]);
      expect(f.keyRing.getPubKey).not.toHaveBeenCalled();
      expect(f.keyRing.needKeyCoinTypeFinalize).not.toHaveBeenCalled();
      expect(f.cosmosKeys.getKey).not.toHaveBeenCalled();
      expect(
        f.cosmosKeys.computeNotFinalizedKeyAddresses
      ).not.toHaveBeenCalled();
      expect(f.starkKeys.getStarknetKey).not.toHaveBeenCalled();
      expect(f.bitcoinKeys.getBitcoinKey).not.toHaveBeenCalled();
      expect(simpleFetch).not.toHaveBeenCalled();
      expect(f.ui.enableChain).not.toHaveBeenCalled();
    }
  );
  it.each([
    "cardano-preview-99",
    "cardano-unflagged",
    "invalid-cardano",
    "missing-1",
  ])("%s fails closed before any calculator/key/query", async (id) => {
    const f = setup();
    const calculate = jest.spyOn(f.service, "calculateTokenScan");
    await f.service.scan("selected", id);
    await f.service.scanWithAllVaults(id);
    expect(calculate).not.toHaveBeenCalled();
    expect(await f.service.calculateTokenScan("selected", id)).toBeUndefined();
    expect(simpleFetch).not.toHaveBeenCalled();
    expect(f.cosmosKeys.getKey).not.toHaveBeenCalled();
  });
  it("bulk preserves Cosmos/EVM/Starknet and one linked Bitcoin scan with both payment keys", async () => {
    const f = setup();
    const calculate = jest.spyOn(f.service, "calculateTokenScan");
    await f.service.scanAll("selected");
    expect(calculate.mock.calls.map(([, id]) => id).sort()).toEqual(
      [
        "cosmos-1",
        "eip155:1",
        "evm-cosmos-1",
        bitcoin("native-segwit").chainId,
        starknet.chainId,
      ].sort()
    );
    expect(f.cosmosKeys.getKey).toHaveBeenCalledTimes(2);
    expect(f.keyRing.getPubKey).toHaveBeenCalledWith("eip155:1", "selected");
    expect(f.starkKeys.getStarknetKey).toHaveBeenCalledWith(
      "selected",
      starknet.chainId
    );
    expect(f.bitcoinKeys.getBitcoinKey.mock.calls).toEqual([
      ["selected", bitcoin("native-segwit").chainId],
      ["selected", bitcoin("taproot").chainId],
    ]);
    const scans = f.service.getTokenScans("selected");
    expect(scans.map((s) => s.chainId).sort()).toEqual(
      [
        "cosmos-1",
        "eip155:1",
        "evm-cosmos-1",
        bitcoin("native-segwit").chainId,
        starknet.chainId,
      ].sort()
    );
    expect(
      scans
        .find((s) => s.linkedChainKey === "bitcoin")
        ?.infos.map((i) => i.assets[0].amount)
    ).toEqual(["7", "0"]);
    expect(
      (simpleFetch as jest.Mock).mock.calls.every(
        ([url]) => !url.includes("cardano")
      )
    ).toBe(true);
  });
  it("all-vault scans selected first; unfinalized Cosmos addresses remain supported", async () => {
    const f = setup();
    f.keyRing.needKeyCoinTypeFinalize.mockReturnValue(true);
    await f.service.scanWithAllVaults("cosmos-1");
    expect(f.cosmosKeys.computeNotFinalizedKeyAddresses.mock.calls).toEqual([
      ["selected", "cosmos-1"],
      ["other", "cosmos-1"],
    ]);
    expect(f.service.getTokenScans("other")[0].infos[0].coinType).toBe(118);
  });
  it("locked and already-enabled routes perform no derivation or fetch", async () => {
    const f = setup();
    f.keyRing.keyRingStatus = "locked";
    await f.service.scan("selected", "cosmos-1");
    await f.service.scanWithAllVaults("cosmos-1");
    await f.service.scanAll("selected");
    expect(
      await f.service.calculateTokenScan("selected", "cosmos-1")
    ).toBeUndefined();
    f.keyRing.keyRingStatus = "unlocked";
    f.ui.isEnabled.mockReturnValue(true);
    await f.service.scanAll("selected");
    await f.service.scan("selected", "cosmos-1");
    expect(simpleFetch).not.toHaveBeenCalled();
    expect(f.cosmosKeys.getKey).not.toHaveBeenCalled();
  });
  it("suggested continuation rechecks current registered family before publishing or enabling", async () => {
    const f = setup();
    await f.service.init();
    const gate = deferred();
    jest.spyOn(f.service, "scanWithAllVaults").mockReturnValue(gate.promise);
    f.service.seed("selected", [scan("cosmos-1")]);
    f.suggest("cosmos-1");
    jest
      .spyOn(f.chains, "resolveRegisteredChainFamily")
      .mockReturnValue(
        f.chains.resolveRegisteredChainFamily("cardano-preview")
      );
    gate.resolve();
    await drain();
    expect(f.ui.enableChain).not.toHaveBeenCalled();
    expect(f.requester.sendMessage).not.toHaveBeenCalled();
  });
  it("linked suggested continuation excludes Cardano while retaining Bitcoin enable", async () => {
    const f = setup();
    await f.service.init();
    jest.spyOn(f.service, "scanWithAllVaults").mockResolvedValue();
    f.service.seed("other", [scan("cosmos-1")]);
    jest
      .spyOn(f.chains, "getModularChainInfoWithLinkedChainKey")
      .mockReturnValue([
        f.chains.getModularChainInfoOrThrow("cardano-preview"),
        f.chains.getModularChainInfoOrThrow(bitcoin("native-segwit").chainId),
      ]);
    f.suggest("cosmos-1", true);
    await drain();
    expect(f.ui.enableChain.mock.calls).toEqual([
      ["other", bitcoin("native-segwit").chainId],
    ]);
    expect(f.requester.sendMessage).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    "suggested continuation waits for actual durable enable (write fails=%s)",
    async (fail) => {
      const f = setup();
      const store = new MemoryKVStore("token-scan-durable-vault");
      const vault = new VaultService(store);
      await vault.init();
      await vault.signUp("public-token-scan-password");
      const id = await vault.addVault(
        "keyRing",
        { name: "public-token-scan-wallet" },
        {}
      );
      await vault.updatePersistenceSections((previous) => ({
        ...previous,
        enabledChains: { [id]: [] },
      }));
      const ui = new ChainsUIService(
        new MemoryKVStore("token-scan-durable-ui"),
        f.chains,
        vault
      );
      await ui.init();
      f.keyRing.getKeyInfos.mockReturnValue([{ id }]);
      const service = new ScanHarness(
        new MemoryKVStore("token-scan-durable-scans"),
        f.requester as unknown as ConstructorParameters<
          typeof TokenScanService
        >[1],
        f.chains,
        ui,
        vault,
        f.keyRing as unknown as ConstructorParameters<
          typeof TokenScanService
        >[5],
        f.cosmosKeys as unknown as ConstructorParameters<
          typeof TokenScanService
        >[6],
        f.starkKeys as unknown as ConstructorParameters<
          typeof TokenScanService
        >[7],
        f.bitcoinKeys as unknown as ConstructorParameters<
          typeof TokenScanService
        >[8]
      );
      await service.init();
      const gate = deferred();
      const entered = deferred();
      const originalSet = store.set.bind(store);
      jest.spyOn(store, "set").mockImplementation(async (key, value) => {
        if (key === ACTIVE_KEY) {
          entered.resolve();
          await gate.promise;
          if (fail) throw new Error("public synthetic write failure");
        }
        return originalSet(key, value);
      });
      const enable = jest.spyOn(ui, "enableChain");
      const warning = jest
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      f.suggest("cosmos-1");
      await entered.promise;
      expect(enable).toHaveBeenCalledWith(id, "cosmos-1");
      expect(ui.isEnabled(id, "cosmos-1")).toBe(false);
      expect(f.requester.sendMessage).not.toHaveBeenCalled();
      gate.resolve();
      await drain();
      expect(ui.isEnabled(id, "cosmos-1")).toBe(!fail);
      expect(f.requester.sendMessage).toHaveBeenCalledTimes(fail ? 0 : 1);
      expect(warning).toHaveBeenCalledTimes(fail ? 1 : 0);
      const restarted = new VaultService(store);
      await restarted.init();
      expect(restarted.persistenceSections.enabledChains[id]).toEqual(
        fail ? [] : ["cosmos"]
      );
    }
  );
});
