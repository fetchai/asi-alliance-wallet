import type { ModularChainInfo } from "@keplr-wallet/types";

export type CardanoNetwork = "mainnet" | "preview" | "preprod" | "sanchonet";

export function getCardanoNetworkFromChainId(chainId: string): CardanoNetwork {
  switch (chainId) {
    case "cardano-mainnet":
      return "mainnet";
    case "cardano-preview":
      return "preview";
    case "cardano-preprod":
      return "preprod";
    case "cardano-sanchonet":
      return "sanchonet";
    default:
      throw new Error(`network_context_invalid_chain: ${chainId}`);
  }
}

type CosmosRegistryEntry = Extract<ModularChainInfo, { cosmos: unknown }>;

/** A registered transport wrapper is not itself an operation capability. */
export type RegisteredChainFamily =
  | { family: "cosmos" | "evm"; chainInfo: CosmosRegistryEntry }
  | {
      family: "cardano";
      chainInfo: CosmosRegistryEntry;
      network: CardanoNetwork;
    }
  | {
      family: "bitcoin";
      chainInfo: Extract<ModularChainInfo, { bitcoin: unknown }>;
    }
  | {
      family: "starknet";
      chainInfo: Extract<ModularChainInfo, { starknet: unknown }>;
    };

/** Exact registry membership only: never infer capability from a caller's prefix. */
export function resolveRegisteredChainFamily(
  chainId: string,
  registry: readonly ModularChainInfo[]
): RegisteredChainFamily | undefined {
  const matches = registry.filter((entry) => entry.chainId === chainId);
  if (matches.length !== 1) return undefined;
  const chainInfo = matches[0];
  const modules = ["cosmos", "bitcoin", "starknet"].filter(
    (module) => module in chainInfo
  );
  if (modules.length !== 1) return undefined;

  if ("cosmos" in chainInfo) {
    if (chainInfo.cosmos.chainId !== chainId) return undefined;
    if (chainInfo.cosmos.features?.includes("cardano")) {
      if (chainInfo.cosmos.evm) return undefined;
      try {
        const network = getCardanoNetworkFromChainId(chainId);
        return { family: "cardano", chainInfo, network };
      } catch (_) {
        return undefined;
      }
    }
    if (chainId.startsWith("cardano-")) return undefined;
    return {
      family: chainInfo.cosmos.evm ? "evm" : "cosmos",
      chainInfo,
    };
  }
  if (chainId.startsWith("cardano-")) return undefined;
  if ("bitcoin" in chainInfo) return { family: "bitcoin", chainInfo };
  if ("starknet" in chainInfo) return { family: "starknet", chainInfo };
  return undefined;
}
