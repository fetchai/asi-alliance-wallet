import type { Cardano } from "@cardano-sdk/core";
import type { CardanoNetwork } from "@keplr-wallet/common";

export {
  CardanoNetwork,
  getCardanoNetworkFromChainId,
} from "@keplr-wallet/common";

export async function getCardanoChainIdFromNetwork(
  network: CardanoNetwork
): Promise<{
  networkId: Cardano.NetworkId;
  networkMagic: Cardano.NetworkMagics;
}> {
  const { Cardano } = await import("@cardano-sdk/core");

  switch (network) {
    case "mainnet":
      return Cardano.ChainIds.Mainnet;
    case "preprod":
      return Cardano.ChainIds.Preprod;
    case "sanchonet":
      return Cardano.ChainIds.Sanchonet;
    case "preview":
    default:
      return Cardano.ChainIds.Preview;
  }
}

export function isCardanoChainId(chainId: string): boolean {
  return chainId.startsWith("cardano-");
}

/** ASI extension chain id for a Cardano network (e.g. preprod → cardano-preprod). */
export function getAsiCardanoChainIdFromNetwork(
  network: CardanoNetwork
): string {
  return `cardano-${network}`;
}
