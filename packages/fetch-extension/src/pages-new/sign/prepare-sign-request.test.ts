import {
  assertSignRequestCurrent,
  prepareSignRequest,
} from "./prepare-sign-request";
const chains = [
  { chainId: "cosmos-2" },
  { chainId: "cardano-preview", features: ["cardano"] },
];
const waiting = (chainId = "cosmos-1", docChain = chainId, adr36 = false) => ({
  id: "request-a",
  data: {
    chainId,
    signDocWrapper: { chainId: docChain, isADR36SignDoc: adr36 },
  },
});
it("preserves original payload chain while metadata uniquely remaps", () => {
  const request = prepareSignRequest(chains, waiting());
  expect(request.requestedChainId).toBe("cosmos-1");
  expect(request.chainInfo.chainId).toBe("cosmos-2");
  assertSignRequestCurrent(request, waiting());
});
it("allows lawful Cosmos ADR36 and rejects strict non-ADR mismatch", () => {
  expect(() =>
    prepareSignRequest(chains, waiting("cosmos-1", "", true))
  ).not.toThrow();
  expect(() =>
    prepareSignRequest(chains, waiting("cosmos-1", "cosmos-2"))
  ).toThrow("chain_changed");
});
it.each([false, true])("denies generic Cardano including ADR36=%s", (adr36) => {
  expect(() =>
    prepareSignRequest(
      chains,
      waiting("cardano-preview", "cardano-preview", adr36)
    )
  ).toThrow("unsupported_signing_capability");
});
it("rejects missing/unknown/replaced request and chain drift", () => {
  expect(() => prepareSignRequest(chains, undefined)).toThrow(
    "missing_request"
  );
  expect(() => prepareSignRequest(chains, waiting("unknown"))).toThrow(
    "unknown_chain"
  );
  const request = prepareSignRequest(chains, waiting());
  expect(() =>
    assertSignRequestCurrent(request, { ...waiting(), id: "successor" })
  ).toThrow("interaction_replaced");
  expect(() => assertSignRequestCurrent(request, waiting("cosmos-2"))).toThrow(
    "chain_changed"
  );
});
