import { MemoryKVStore } from "@keplr-wallet/common";
import { DeferInitialQueryController } from "@keplr-wallet/stores";
import type { MessageRequester } from "@keplr-wallet/router";
import type { NetworkProjection } from "@keplr-wallet/background";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainStore } from "./index";

jest.mock("@keplr-wallet/background", () =>
  jest.requireActual("../../../../background/build/chains/messages.js")
);
jest.mock("@cardano-sdk/web-extension", () => ({}));
jest.mock("@cardano-sdk/tx-construction", () => ({}));
jest.mock("@cardano-sdk/key-management", () => ({}));
jest.mock("../../../../../node_modules/@cosmjs/encoding", () => ({
  fromHex: (hex: string) => Buffer.from(hex, "hex"),
  toHex: (data: Uint8Array) => Buffer.from(data).toString("hex"),
  toAscii: (text: string) => Buffer.from(text, "ascii"),
}));

const coin = { coinMinimalDenom: "afet", coinDenom: "FET", coinDecimals: 18 };
const fetch = {
  rpc: "https://rpc.example.test",
  rest: "https://rest.example.test",
  chainId: "fetchhub-4",
  chainName: "Fetch Hub",
  stakeCurrency: coin,
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("fetch"),
  currencies: [coin],
  feeCurrencies: [coin],
};
const hidden = { ...fetch, chainId: "hidden-1", hideInUI: true };
const chainInfos = [fetch, hidden];
const projection: NetworkProjection = {
  selection: { chainId: fetch.chainId, revision: 1 },
  configGeneration: 1,
  chainInfos,
  modularChainInfos: [],
};

function fixture() {
  const kv = new MemoryKVStore("mobile-bootstrap");
  const queries = new DeferInitialQueryController();
  const requester = { sendMessage: jest.fn(async () => projection) };
  const build = () =>
    new ChainStore(
      kv,
      chainInfos,
      requester as unknown as MessageRequester,
      queries
    );
  return { kv, queries, requester, build };
}

describe("mobile ChainStore cold boot", () => {
  it("awaits visibility before releasing queries and preserves an explicit empty list", async () => {
    const { kv, queries, build } = fixture();
    await kv.set("chain_info_in_ui_config", { disabledChains: [] });
    const actualGet = kv.get.bind(kv);
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest.spyOn(kv, "get").mockImplementation(async (key) => {
      await waiting;
      return actualGet(key);
    });
    const store = build();
    try {
      await Promise.resolve();
      expect(store.isInitializing).toBe(true);
      expect(queries.isReady).toBe(false);
      release();
      await store.waitUntilInitialized();
      expect(queries.isReady).toBe(true);
      expect(store.chainInfosInUI.map((chain) => chain.chainId)).toEqual([
        fetch.chainId,
        hidden.chainId,
      ]);
    } finally {
      store.dispose();
    }
  });

  it("keeps queries blocked on a failed visibility read and recovers on a successful pull", async () => {
    const { kv, queries, build } = fixture();
    jest
      .spyOn(kv, "get")
      .mockRejectedValueOnce(new Error("storage unavailable"));
    const warning = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const store = build();
    try {
      await expect(store.waitUntilInitialized()).rejects.toThrow(
        "network_projection_not_ready"
      );
      expect(queries.isReady).toBe(false);
      expect(store.isInitializing).toBe(true);
      await store.syncNetworkProjection();
      await store.waitUntilInitialized();
      expect(queries.isReady).toBe(true);
      expect(store.chainInfosInUI.map((chain) => chain.chainId)).toEqual([
        fetch.chainId,
      ]);
    } finally {
      warning.mockRestore();
      store.dispose();
    }
  });
});
