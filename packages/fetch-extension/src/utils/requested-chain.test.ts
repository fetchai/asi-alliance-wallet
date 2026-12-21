import {
  assertRequestedChainIdentity,
  captureRequestedOwner,
  rejectTargetForRenderedRequest,
  resolveRequestedChain,
} from "./requested-chain";
const chains = [
  { chainId: "cosmos-2" },
  { chainId: "eip155:1" },
  { chainId: "cardano-preview", features: ["cardano"] },
  { chainId: "cardano-preprod", features: ["cardano"] },
];
describe("requested metadata and strict payload identity", () => {
  it("resolves exact and unique Cosmos metadata without selection access", () => {
    expect(resolveRequestedChain(chains, "cosmos-2")).toBe(chains[0]);
    expect(resolveRequestedChain(chains, "cosmos-1")).toBe(chains[0]);
    expect(resolveRequestedChain(chains, "cardano-preview")).toBe(chains[2]);
  });
  it("rejects ambiguous Cosmos versions and unknown/full Cardano aliases", () => {
    expect(() =>
      resolveRequestedChain([...chains, { chainId: "cosmos-3" }], "cosmos-1")
    ).toThrow("unknown_chain");
    for (const id of ["", "unknown-1", "cardano", "cardano-unknown"])
      expect(() => resolveRequestedChain(chains, id)).toThrow();
  });
  it.each([
    ["cosmos-1", "cosmos-2"],
    ["cosmos", "cosmos-0"],
    ["cardano-preview", "cardano-preprod"],
  ])("keeps %s distinct from %s", (a, b) => {
    expect(() => assertRequestedChainIdentity(a, b)).toThrow("chain_changed");
    expect(() => assertRequestedChainIdentity(a, a)).not.toThrow();
  });
  it("captures the existing selected wallet/unlocked projection", () => {
    const store = {
      selectedKeyInfo: { id: "wallet-a", type: "mnemonic" },
      status: "unlocked",
    };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    validate();
    store.status = "locked";
    expect(validate).toThrow("wallet_changed");
    store.status = "unlocked";
    store.selectedKeyInfo = { id: "wallet-b", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
  });
  it("keyring hydration is pending, not a terminal owner change", () => {
    const store: {
      selectedKeyInfo?: { id: string; type: string };
      status: string;
    } = { status: "not-loaded" };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    expect(validate).toThrow("keyring_not_ready");
    expect(validate).toThrow("keyring_not_ready");
    store.status = "unlocked";
    store.selectedKeyInfo = { id: "wallet-a", type: "mnemonic" };
    expect(validate).not.toThrow();
  });
  it("binds to the confirmed owner, not to a wallet selected after loading", () => {
    const store: {
      selectedKeyInfo?: { id: string; type: string };
      status: string;
    } = { status: "not-loaded" };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    store.status = "unlocked";
    store.selectedKeyInfo = { id: "wallet-b", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
    store.selectedKeyInfo = { id: "wallet-a", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
  });
  it("hydrating into a locked keyring is terminal for the request", () => {
    const store: {
      selectedKeyInfo?: { id: string; type: string };
      status: string;
    } = { status: "not-loaded" };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    store.status = "locked";
    expect(validate).toThrow("wallet_changed");
    store.status = "unlocked";
    store.selectedKeyInfo = { id: "wallet-a", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
  });
  it("lock/unlock and wallet switch/return stay revoked after a valid capture", () => {
    const store = {
      selectedKeyInfo: { id: "wallet-a", type: "mnemonic" },
      status: "unlocked",
    };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    validate();
    store.status = "locked";
    expect(validate).toThrow("wallet_changed");
    store.status = "unlocked";
    expect(validate).toThrow("wallet_changed");
    store.selectedKeyInfo = { id: "wallet-b", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
    store.selectedKeyInfo = { id: "wallet-a", type: "mnemonic" };
    expect(validate).toThrow("wallet_changed");
  });
  it("a key type change on the same vault id revokes the request", () => {
    const store = {
      selectedKeyInfo: { id: "wallet-a", type: "mnemonic" },
      status: "unlocked",
    };
    const validate = captureRequestedOwner(store, {
      keyId: "wallet-a",
      keyType: "mnemonic",
    });
    validate();
    store.selectedKeyInfo = { id: "wallet-a", type: "ledger" };
    expect(validate).toThrow("wallet_changed");
  });
});
describe("Reject is bound to the rendered request", () => {
  const rendered = {
    id: "first",
    type: "request-sign-cosmos",
    chainId: "cosmos-1",
  };
  it("targets the request the window rendered", () => {
    expect(rejectTargetForRenderedRequest(rendered, { ...rendered })).toBe(
      "first"
    );
  });
  it.each([
    ["id", { type: "request-sign-cosmos", chainId: "cosmos-1", id: "next" }],
    [
      "type",
      { id: "first", type: "request-sign-ethereum", chainId: "cosmos-1" },
    ],
    [
      "chain",
      { id: "first", type: "request-sign-cosmos", chainId: "cosmos-2" },
    ],
  ])(
    "a stale handler skips a replacement that differs in %s",
    (_what, live) => {
      expect(rejectTargetForRenderedRequest(rendered, live)).toBeUndefined();
    }
  );
  it("the re-rendered successor is rejected normally", () => {
    const successor = {
      id: "next",
      type: "request-sign-cosmos",
      chainId: "cosmos-1",
    };
    // The old render never touches the successor.
    expect(rejectTargetForRenderedRequest(rendered, successor)).toBeUndefined();
    // Once the successor is the rendered request, Reject works as usual.
    expect(rejectTargetForRenderedRequest(successor, successor)).toBe("next");
  });
  it("nothing is targeted without a rendered or a live request", () => {
    expect(rejectTargetForRenderedRequest(undefined, rendered)).toBeUndefined();
    expect(rejectTargetForRenderedRequest(rendered, undefined)).toBeUndefined();
  });
});
