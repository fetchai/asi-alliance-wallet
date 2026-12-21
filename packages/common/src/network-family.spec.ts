import type { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import {
  CardanoNetwork,
  getCardanoNetworkFromChainId,
  resolveRegisteredChainFamily,
} from "./network-family";

const cosmos = (
  chainId: string,
  features: string[] = [],
  evm?: ChainInfo["evm"]
): Extract<ModularChainInfo, { cosmos: unknown }> => ({
  chainId,
  chainName: chainId,
  cosmos: {
    chainId,
    chainName: chainId,
    rpc: "https://rpc.invalid",
    rest: "https://rest.invalid",
    stakeCurrency: {
      coinDenom: "TEST",
      coinMinimalDenom: "utest",
      coinDecimals: 6,
    },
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
});

const bitcoin = (
  chainId: string
): Extract<ModularChainInfo, { bitcoin: unknown }> => ({
  chainId,
  chainName: chainId,
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId,
    rpc: "https://rpc.invalid",
    rest: "https://rest.invalid",
    bip44: { coinType: 0 },
    currencies: [],
  },
});

const starknet = (
  chainId: string
): Extract<ModularChainInfo, { starknet: unknown }> => ({
  chainId,
  chainName: chainId,
  starknet: {
    chainId,
    rpc: "https://rpc.invalid",
    currencies: [],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
});

describe("shared registered family boundary", () => {
  it.each<CardanoNetwork>(["mainnet", "preview", "preprod", "sanchonet"])(
    "maps and resolves registered Cardano %s exactly",
    (network) => {
      const chainId = `cardano-${network}`;
      const entry = cosmos(chainId, ["cardano"]);
      expect(getCardanoNetworkFromChainId(chainId)).toBe(network);
      const result = resolveRegisteredChainFamily(chainId, [entry]);
      expect(result).toEqual({ family: "cardano", chainInfo: entry, network });
      expect(result?.chainInfo).toBe(entry);
    }
  );

  it.each([
    "",
    "cardano",
    "cardano-unknown",
    "cardano-preview-1",
    "CARDANO-mainnet",
    "cosmoshub-4",
  ])("preserves the exact invalid-chain error for %s", (chainId) => {
    expect(() => getCardanoNetworkFromChainId(chainId)).toThrow(
      new Error(`network_context_invalid_chain: ${chainId}`)
    );
  });

  it.each([
    ["cosmos", cosmos("cosmoshub-4")],
    ["evm", cosmos("eip155:1", [], { chainId: 1, rpc: "https://rpc.invalid" })],
    ["bitcoin", bitcoin("bip122:000000000019d6689c085ae165831e93")],
    ["starknet", starknet("starknet:SN_MAIN")],
  ] as const)("preserves registered %s", (family, entry) => {
    expect(resolveRegisteredChainFamily(entry.chainId, [entry])).toEqual({
      family,
      chainInfo: entry,
    });
  });

  it("requires exact membership, metadata and one unambiguous module", () => {
    const valid = cosmos("cardano-preview", ["cardano"]);
    const malformed: readonly [string, readonly ModularChainInfo[]][] = [
      [valid.chainId, []],
      [valid.chainId, [valid, valid]],
      [valid.chainId, [cosmos(valid.chainId)]],
      ["cardano-preview-1", [valid]],
      ["cardano-preview-1", [cosmos("cardano-preview-1", ["cardano"])]],
      ["forged", [cosmos("forged", ["cardano"])]],
      ["cardano-unknown", [cosmos("cardano-unknown", ["cardano"])]],
      [
        valid.chainId,
        [{ ...valid, cosmos: { ...valid.cosmos, chainId: "cardano-mainnet" } }],
      ],
      [
        valid.chainId,
        [
          cosmos(valid.chainId, ["cardano"], {
            chainId: 1,
            rpc: "https://rpc.invalid",
          }),
        ],
      ],
      [
        valid.chainId,
        [{ ...valid, starknet: starknet(valid.chainId).starknet }],
      ],
      [valid.chainId, [bitcoin(valid.chainId)]],
      [valid.chainId, [starknet(valid.chainId)]],
      [
        "cosmoshub-4",
        [{ ...cosmos("cosmoshub-4"), bitcoin: bitcoin("cosmoshub-4").bitcoin }],
      ],
      [
        "cosmoshub-4",
        [{ ...cosmos("cosmoshub-4"), cosmos: cosmos("other").cosmos }],
      ],
    ];
    for (const [chainId, registry] of malformed) {
      expect(resolveRegisteredChainFamily(chainId, registry)).toBeUndefined();
    }
  });
});
