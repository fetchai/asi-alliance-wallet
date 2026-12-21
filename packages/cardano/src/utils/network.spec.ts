import {
  CardanoNetwork,
  getCardanoNetworkFromChainId,
  getAsiCardanoChainIdFromNetwork,
} from "../..";
import { getCardanoNetworkFromChainId as sharedMapper } from "@keplr-wallet/common";
import { getCardanoNetworkFromChainId as legacyMapper } from "./network";

describe("public Cardano network compatibility", () => {
  it("re-exports the canonical mapper at both public paths", () => {
    expect(getCardanoNetworkFromChainId).toBe(sharedMapper);
    expect(legacyMapper).toBe(sharedMapper);
  });

  it.each<CardanoNetwork>(["mainnet", "preview", "preprod", "sanchonet"])(
    "preserves the public mapping and reverse helper for %s",
    (network) => {
      const chainId = getAsiCardanoChainIdFromNetwork(network);
      expect(chainId).toBe(`cardano-${network}`);
      expect(getCardanoNetworkFromChainId(chainId)).toBe(network);
    }
  );

  it.each(["cardano-preview-1", "cardano-unknown", "cosmoshub-4"])(
    "preserves the public error for %s",
    (chainId) => {
      expect(() => getCardanoNetworkFromChainId(chainId)).toThrow(
        new Error(`network_context_invalid_chain: ${chainId}`)
      );
    }
  );
});
