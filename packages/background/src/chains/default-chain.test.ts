import {
  getDefaultFallbackChainId,
  PREFERRED_DEFAULT_CHAIN_ID,
} from "./default-chain";

describe("getDefaultFallbackChainId", () => {
  it("prefers fetchhub-4 when present and non-Cardano", () => {
    const chainInfos = [
      { chainId: "cardano-preview", features: ["cardano"] },
      { chainId: PREFERRED_DEFAULT_CHAIN_ID, features: ["cosmos"] },
    ];
    expect(getDefaultFallbackChainId(chainInfos)).toBe(
      PREFERRED_DEFAULT_CHAIN_ID
    );
  });

  it("uses first non-Cardano when preferred id is missing", () => {
    const chainInfos = [
      { chainId: "cardano-preview", features: ["cardano"] },
      { chainId: "other-cosmos", features: [] },
    ];
    expect(getDefaultFallbackChainId(chainInfos)).toBe("other-cosmos");
  });

  it("skips preferred id when that chain is Cardano", () => {
    const chainInfos = [
      {
        chainId: PREFERRED_DEFAULT_CHAIN_ID,
        features: ["cardano"],
      },
      { chainId: "cosmos-net", features: ["cosmos"] },
    ];
    expect(getDefaultFallbackChainId(chainInfos)).toBe("cosmos-net");
  });

  it("uses the first registered chain when every chain is Cardano", () => {
    expect(
      getDefaultFallbackChainId([
        { chainId: "cardano-preview", features: ["cardano"] },
        { chainId: "cardano-mainnet", features: ["cardano"] },
      ])
    ).toBe("cardano-preview");
  });

  it("returns no fallback for an empty registry", () => {
    expect(getDefaultFallbackChainId([])).toBe("");
  });
});
