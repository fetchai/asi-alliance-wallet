import {
  getNativeBridgeModeByChainId,
  type NativeFetBridgeMode,
} from "./native-bridge-mode";

describe("getNativeBridgeModeByChainId", () => {
  const cases: Array<[string, NativeFetBridgeMode]> = [
    ["eip155:1", "ethereum"],
    ["fetchhub-4", "fetchhub"],
    ["1", "none"],
    ["cardano-mainnet", "none"],
    ["cardano-preprod", "none"],
    ["cardano-preview", "none"],
    ["56", "none"],
    ["eip155:56", "none"],
    ["osmosis-1", "none"],
    ["fetchhub-3", "none"],
  ];

  it.each(cases)("chainId %s -> %s", (chainId, expected) => {
    expect(getNativeBridgeModeByChainId(chainId)).toBe(expected);
  });
});
