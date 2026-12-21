import {
  assertViewingKeyRequestCurrent,
  prepareViewingKeyRequest,
} from "./prepare-viewing-key-request";
const chains = [{ chainId: "secret-2" }];
const waiting = (chainIds = ["secret-1"], marker = "secret20-viewing-key") => ({
  id: "view-a",
  data: {
    chainIds,
    options: {
      permissionTypeForMessage: marker,
      interactionData: { contractAddress: "secret1public" },
    },
  },
});
it("captures single typed request without selected-chain dependency", () => {
  const request = prepareViewingKeyRequest(chains, waiting());
  expect(request.requestedChainId).toBe("secret-1");
  expect(request.chainInfo.chainId).toBe("secret-2");
  expect(request.contractAddress).toBe("secret1public");
  assertViewingKeyRequestCurrent(request, waiting());
});
it.each([[[]], [["secret-1", "secret-2"]], [["unknown"]]])(
  "rejects invalid chain set %s",
  (ids) => {
    expect(() => prepareViewingKeyRequest(chains, waiting(ids))).toThrow();
  }
);
it("rejects wrong marker, missing request and malformed contract", () => {
  expect(() =>
    prepareViewingKeyRequest(chains, waiting(["secret-1"], "basic"))
  ).toThrow("wrong_permission_type");
  expect(() => prepareViewingKeyRequest(chains, undefined)).toThrow(
    "missing_request"
  );
  const data = waiting();
  data.data.options.interactionData.contractAddress = "";
  expect(() => prepareViewingKeyRequest(chains, data)).toThrow(
    "invalid_contract_address"
  );
});
it("re-evaluates registry catch-up without replacing waiting object", () => {
  const data = waiting();
  const registry: { chainId: string }[] = [];
  expect(() => prepareViewingKeyRequest(registry, data)).toThrow(
    "unknown_chain"
  );
  registry.push(chains[0]);
  expect(prepareViewingKeyRequest(registry, data).id).toBe(data.id);
});
it("rejects replacement, chain drift and type drift", () => {
  const request = prepareViewingKeyRequest(chains, waiting());
  for (const data of [
    { ...waiting(), id: "next" },
    waiting(["secret-2"]),
    waiting(["secret-1"], "basic"),
  ])
    expect(() => assertViewingKeyRequestCurrent(request, data)).toThrow();
});
