import type { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { resolveRegisteredChainFamily } from "./network-family";
import { resolveRegisteredChainFamily as sharedResolver } from "@keplr-wallet/common";

const wrap = (chainId: string, features: string[] = []): ModularChainInfo => ({
  chainId,
  chainName: chainId,
  cosmos: { chainId, features } as ChainInfo,
});

describe("registered family boundary", () => {
  it("re-exports the shared resolver by identity", () => {
    expect(resolveRegisteredChainFamily).toBe(sharedResolver);
  });

  it.each(["mainnet", "preview", "preprod", "sanchonet"])(
    "maps registered Cardano %s exactly",
    (network) => {
      const chainId = `cardano-${network}`;
      const chainInfo = wrap(chainId, ["cardano"]);
      expect(resolveRegisteredChainFamily(chainId, [chainInfo])).toEqual({
        family: "cardano",
        chainInfo,
        network,
      });
    }
  );

  it.each([
    ["cardano-preview", []],
    ["cardano-unknown", [wrap("cardano-unknown", ["cardano"])]],
    ["cardano-preview", [wrap("cardano-preview")]],
    ["forged", [wrap("forged", ["cardano"])]],
    ["cardano-preview-1", [wrap("cardano-preview", ["cardano"])]],
    ["cardano-preview-1", [wrap("cardano-preview-1", ["cardano"])]],
  ] as [string, ModularChainInfo[]][])(
    "rejects unregistered or forged %s (%j)",
    (chainId, registry) => {
      expect(resolveRegisteredChainFamily(chainId, registry)).toBeUndefined();
    }
  );

  it("rejects duplicate entries and mismatched nested metadata", () => {
    const entry = wrap("cardano-preview", ["cardano"]);
    expect(
      resolveRegisteredChainFamily(entry.chainId, [entry, entry])
    ).toBeUndefined();
    expect(
      resolveRegisteredChainFamily(entry.chainId, [
        {
          ...entry,
          cosmos: {
            chainId: "cardano-mainnet",
            features: ["cardano"],
          } as ChainInfo,
        },
      ])
    ).toBeUndefined();
  });

  it("rejects ambiguous EVM/Cardano and multiple modules", () => {
    const entry = wrap("cardano-preview", ["cardano"]);
    if (!("cosmos" in entry)) throw new Error("Expected Cosmos wrapper");
    expect(
      resolveRegisteredChainFamily(entry.chainId, [
        {
          ...entry,
          cosmos: {
            ...entry.cosmos,
            evm: { chainId: 1, rpc: "https://invalid.example" },
          },
        },
      ])
    ).toBeUndefined();
    expect(
      resolveRegisteredChainFamily(entry.chainId, [
        {
          ...entry,
          starknet: {
            chainId: entry.chainId,
            rpc: "",
            currencies: [],
            ethContractAddress: "",
            strkContractAddress: "",
          },
        },
      ])
    ).toBeUndefined();
  });
});
