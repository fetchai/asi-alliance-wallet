import { selectChainAndPersistWiring } from "./select-chain-and-persist-wiring";

async function runGenerator(
  iterator: Generator<PromiseLike<unknown>, unknown, unknown>
): Promise<unknown> {
  let next = iterator.next();

  while (!next.done) {
    try {
      const resolved = await next.value;
      next = iterator.next(resolved);
    } catch (error) {
      if (!iterator.throw) {
        throw error;
      }
      next = iterator.throw(error);
    }
  }

  return next.value;
}

describe("selectChainAndPersistWiring during overlapping selects", () => {
  it("awaits ack for B even while a later C is also requested; both sync projection", async () => {
    const calls: string[] = [];

    let releaseB!: (value: { chainId: string; revision: number }) => void;
    const bAck = new Promise<{ chainId: string; revision: number }>(
      (resolve) => {
        releaseB = resolve;
      }
    );

    const sendSelect = async (chainId: string) => {
      calls.push(`send:${chainId}`);
      if (chainId === "dorado-1") {
        return bAck;
      }
      return { chainId: "eip155:11155111", revision: 3 };
    };

    const persistB = runGenerator(
      selectChainAndPersistWiring(
        {
          sendSelectSelectedChain: sendSelect,
          syncProjection: async () => {
            calls.push("sync:b");
            return "applied";
          },
          saveLastViewChainId: async () => {
            calls.push("persist");
          },
        },
        "dorado-1"
      )
    );

    await Promise.resolve();
    expect(calls).toContain("send:dorado-1");

    await runGenerator(
      selectChainAndPersistWiring(
        {
          sendSelectSelectedChain: sendSelect,
          syncProjection: async () => {
            calls.push("sync:c");
            return "applied";
          },
          saveLastViewChainId: async () => {
            calls.push("persist");
          },
        },
        "eip155:11155111"
      )
    );

    expect(calls).toContain("sync:c");

    releaseB({ chainId: "dorado-1", revision: 2 });
    await persistB;
    expect(calls).toContain("sync:b");
  });

  it("does not resolve without sending Select (no startup deferral)", async () => {
    const calls: string[] = [];

    await runGenerator(
      selectChainAndPersistWiring(
        {
          sendSelectSelectedChain: async (chainId) => {
            calls.push(`send:${chainId}`);
            return { chainId, revision: 2 };
          },
          syncProjection: async () => {
            calls.push("sync");
            return "applied";
          },
          saveLastViewChainId: async () => {
            calls.push("persist");
          },
        },
        "dorado-1"
      )
    );

    expect(calls).toEqual(["send:dorado-1", "sync", "persist"]);
  });
});

describe("sign/token selection gating helpers", () => {
  it("treats rejected selection as not ready for sensitive work", async () => {
    await expect(
      runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async () => {
              throw new Error("network_switch_superseded");
            },
            syncProjection: async () => "applied",
            saveLastViewChainId: async () => undefined,
          },
          "dorado-1"
        )
      )
    ).rejects.toThrow("network_switch_superseded");
  });

  it("projection retry-scheduled after ack does not fail the switch", async () => {
    await expect(
      runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async (chainId) => ({
              chainId,
              revision: 1,
            }),
            syncProjection: async () => "retry-scheduled",
            saveLastViewChainId: async () => undefined,
          },
          "dorado-1"
        )
      )
    ).resolves.toBeUndefined();
  });
});

describe("ACK vs projection sync", () => {
  it("Select ACK succeeds while subsequent syncNow is retry-scheduled", async () => {
    const events: string[] = [];
    await expect(
      runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async (chainId) => {
              events.push(`ack:${chainId}`);
              return { chainId, revision: 4 };
            },
            syncProjection: async () => {
              events.push("sync:retry-scheduled");
              return "retry-scheduled";
            },
            saveLastViewChainId: async () => {
              events.push("persist-last-view");
            },
          },
          "starknet:SN_SEPOLIA"
        )
      )
    ).resolves.toBeUndefined();

    expect(events).toEqual(["ack:starknet:SN_SEPOLIA", "sync:retry-scheduled"]);
  });
});

describe("approval completion boundary (background owns add→select)", () => {
  it("models CommitAdd then Select before external resolve", async () => {
    const events: string[] = [];

    const waitApprove = async () => {
      events.push("ui-approve");
    };

    const externalRequest = (async () => {
      await waitApprove();
      events.push("commit-add");
      events.push("commit-select");
      events.push("external-resolve");
    })();

    await externalRequest;
    expect(events).toEqual([
      "ui-approve",
      "commit-add",
      "commit-select",
      "external-resolve",
    ]);
  });

  it("models switch Select only after approval, before external resolve", async () => {
    const events: string[] = [];

    const waitApprove = async () => {
      events.push("ui-approve");
      return "dorado-1";
    };

    const externalSwitch = (async () => {
      const chainId = await waitApprove();
      events.push(`commit-select:${chainId}`);
      events.push("external-resolve");
    })();

    await externalSwitch;
    expect(events).toEqual([
      "ui-approve",
      "commit-select:dorado-1",
      "external-resolve",
    ]);
  });
});

describe("keyring surfaces apply-only", () => {
  it("applies snapshot without issuing Select write-back", async () => {
    const calls: string[] = [];
    let local = { chainId: "fetchhub-4", revision: 1 };

    const applyOnly = async (snapshot: {
      chainId: string;
      revision: number;
    }) => {
      calls.push(`apply:${snapshot.chainId}:${snapshot.revision}`);
      if (snapshot.revision >= local.revision) {
        local = snapshot;
      }
    };

    await applyOnly({ chainId: "dorado-1", revision: 5 });
    expect(calls).toEqual(["apply:dorado-1:5"]);
    expect(local).toEqual({ chainId: "dorado-1", revision: 5 });
    expect(calls.some((c) => c.startsWith("select:"))).toBe(false);
  });
});

// These cases use the actual production store, controller, hydration gate and latch.
// Only public transport/KV/keyring fixtures are synthetic; no store/helper mocks.
describe("production ChainStore projection wiring", () => {
  const currency = {
    coinDenom: "ATOM",
    coinMinimalDenom: "uatom",
    coinDecimals: 6,
  };
  const cosmos = (chainId: string) => ({
    chainId,
    chainName: chainId,
    rpc: "https://rpc.example",
    rest: "https://rest.example",
    bip44: { coinType: 118 },
    bech32Config: {
      bech32PrefixAccAddr: "cosmos",
      bech32PrefixAccPub: "cosmospub",
      bech32PrefixValAddr: "cosmosvaloper",
      bech32PrefixValPub: "cosmosvaloperpub",
      bech32PrefixConsAddr: "cosmosvalcons",
      bech32PrefixConsPub: "cosmosvalconspub",
    },
    currencies: [currency],
    stakeCurrency: currency,
    feeCurrencies: [currency],
  });
  const tick = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  async function setup(fail = false, lastView?: string) {
    const { ChainStore } = await import("./index");
    const { DeferInitialQueryController } = await import(
      "@keplr-wallet/stores"
    );
    const { observable } = await import("mobx");
    const calls: string[] = [];
    const saved: [string, unknown][] = [];
    let selection = { chainId: "cosmoshub-4", revision: 1 };
    let failing = fail;
    let supersede = false;
    let rejectSelect = false;
    let enabledWait: (() => Promise<string[]>) | undefined;
    let mutationWait: ((vaultId: string) => Promise<string[]>) | undefined;
    const chains = [
      cosmos("cosmoshub-4"),
      cosmos("osmosis-1"),
      {
        ...cosmos("eip155:1"),
        evm: { rpc: "https://evm.example", chainId: 1 },
      },
    ];
    const modular = [
      ...chains.map((c) => ({
        chainId: c.chainId,
        chainName: c.chainName,
        cosmos: c,
      })),
      {
        chainId: "bip122:public",
        chainName: "Bitcoin",
        linkedChainKey: "bitcoin",
        bitcoin: {
          rpc: "https://btc.example",
          rest: "https://btc-rest.example",
          chainId: "bip122:public",
          bip44: { coinType: 0 },
          currencies: [currency],
        },
      },
      {
        chainId: "starknet:public",
        chainName: "Starknet",
        starknet: {
          rpc: "https://stark.example",
          chainId: "starknet:public",
          currencies: [],
          ethContractAddress: "0x1",
          strkContractAddress: "0x2",
        },
      },
    ];
    const keyRing: any = observable({
      selectedKeyInfo: { id: "vault-a", type: "mnemonic" },
      status: "locked",
    });
    keyRing.waitUntilInitialized = async () => undefined;
    const requester: any = {
      sendMessage: async (_port: string, msg: any) => {
        const type = msg.type();
        calls.push(type);
        if (type === "get-network-projection") {
          if (failing) throw new Error("offline");
          return {
            configGeneration: 0,
            selection: { ...selection },
            chainInfos: chains,
            modularChainInfos: modular,
          };
        }
        if (type === "set-selected-chain") {
          if (rejectSelect) throw new Error("commit_failed");
          selection = {
            chainId: supersede ? "cosmoshub-4" : msg.chainId,
            revision: selection.revision + 1,
          };
          return undefined; // The public contract remains void.
        }
        if (type === "get-enabled-chain-identifiers")
          return enabledWait && msg.vaultId === "vault-a"
            ? enabledWait()
            : msg.vaultId === "vault-a"
            ? ["cosmoshub"]
            : ["osmosis"];
        if (
          [
            "chains-ui-enable-chains",
            "chains-ui-disable-chains",
            "chains-ui-toggle-chains",
          ].includes(type) &&
          mutationWait
        ) {
          return mutationWait(msg.vaultId);
        }
        if (type === "get-token-scans")
          return {
            vaultId: msg.vaultId,
            tokenScans: [],
            tokenScansWithoutDismissed: [],
          };
        if (type === "TryUpdateEnabledChainInfosMsg") return false;
        if (type === "set-chain-endpoints" || type === "clear-chain-endpoints")
          return { chainInfos: [], modularChainInfos: [] };
        throw new Error("unexpected transport: " + type);
      },
    };
    const kv: any = {
      get: async (key: string) =>
        key === "extension_last_view_chain_id" ? lastView : undefined,
      set: async (key: string, value: unknown) => {
        saved.push([key, value]);
      },
    };
    const gate = new DeferInitialQueryController();
    const ready = jest.spyOn(gate, "ready");
    const store = new ChainStore(kv, chains, requester, keyRing, false, gate);
    await tick();
    return {
      store,
      requester,
      chains,
      keyRing,
      calls,
      saved,
      ready,
      modular,
      setFail: (v: boolean) => {
        failing = v;
      },
      rejectSelect: () => {
        rejectSelect = true;
      },
      deferEnabled: (fn: () => Promise<string[]>) => {
        enabledWait = fn;
      },
      deferMutation: (fn: (vaultId: string) => Promise<string[]>) => {
        mutationWait = fn;
      },
      supersede: () => {
        supersede = true;
      },
      tick,
    };
  }
  it("hydrates authoritative selection despite stale last-view, preserves families/current/save and explicit void commit -> ACK -> projection", async () => {
    const f = await setup(false, "osmosis-1");
    try {
      await f.store.waitUntilInitialized();
      expect(f.ready).toHaveBeenCalledTimes(1);
      expect(f.store.projectionReady).toBe(true);
      expect(f.store.selectedChainId).toBe("cosmoshub-4");
      expect(f.store.current.chainId).toBe("cosmoshub-4");
      expect(f.calls).not.toContain("set-selected-chain");
      expect(f.store.hasModularChain("eip155:1")).toBe(true);
      expect(f.store.hasModularChain("bip122:public")).toBe(true);
      expect(f.store.hasModularChain("starknet:public")).toBe(true);
      f.calls.length = 0;
      await f.store.selectChain("osmosis-1");
      expect(f.calls.slice(0, 3)).toEqual([
        "set-selected-chain",
        "get-network-projection",
        "get-network-projection",
      ]);
      expect(f.store.selectedChainId).toBe("osmosis-1");
      expect(f.saved).toContainEqual([
        "extension_last_view_chain_id",
        "osmosis-1",
      ]);
    } finally {
      f.store.dispose();
    }
  });
  it("rejects a failed hydration waiter and closes existing selection/endpoints locally, then recovers once", async () => {
    const f = await setup(true);
    try {
      await expect(f.store.waitUntilInitialized()).rejects.toThrow(
        "network_projection_not_ready"
      );
      const count = f.calls.length;
      await expect(f.store.selectChain("osmosis-1")).rejects.toThrow(
        "network_projection_not_ready"
      );
      await expect(
        f.store.setChainEndpoints("cosmoshub-4", "rpc", "rest") as any
      ).rejects.toThrow("network_projection_not_ready");
      expect(f.calls).toHaveLength(count);
      expect(f.store.acceptedRevision).toBe(0);
      expect(f.ready).not.toHaveBeenCalled();
      f.setFail(false);
      expect(await f.store.syncNetworkProjection()).toBe("applied");
      await f.store.waitUntilInitialized();
      expect(f.ready).toHaveBeenCalledTimes(1);
      expect(f.store.isInitializing).toBe(false);
    } finally {
      f.store.dispose();
    }
  });
  it("leaves projection and last-view unchanged when the real selection commit rejects", async () => {
    const f = await setup();
    try {
      await f.store.waitUntilInitialized();
      f.rejectSelect();
      await expect(f.store.selectChain("osmosis-1")).rejects.toThrow(
        "commit_failed"
      );
      expect(f.store.selectedChainId).toBe("cosmoshub-4");
      expect(f.store.acceptedRevision).toBe(1);
      expect(
        f.saved.some(([key]) => key === "extension_last_view_chain_id")
      ).toBe(false);
    } finally {
      f.store.dispose();
    }
  });
  it("retains the endpoint refresh latch through failed post-write hydration and clears after recovery", async () => {
    const f = await setup();
    const { ObservableQuery } = await import("@keplr-wallet/stores");
    const refresh = jest
      .spyOn(ObservableQuery, "refreshAllObserved")
      .mockImplementation(() => undefined);
    try {
      await f.store.waitUntilInitialized();
      f.setFail(true);
      await (f.store.setChainEndpoints("cosmoshub-4", "rpc", "rest") as any);
      expect(refresh).not.toHaveBeenCalled();
      f.setFail(false);
      await f.store.syncNetworkProjection();
      expect(refresh).toHaveBeenCalledTimes(1);
      await f.store.syncNetworkProjection();
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      refresh.mockRestore();
      f.store.dispose();
    }
  });
  it("ignores a late enabled-chain response from the previously selected vault", async () => {
    const f = await setup();
    const { runInAction } = await import("mobx");
    try {
      await f.store.waitUntilInitialized();
      let release!: (value: string[]) => void;
      f.deferEnabled(
        () =>
          new Promise<string[]>((resolve) => {
            release = resolve;
          })
      );
      const old = f.store.updateEnabledChainIdentifiersFromBackground();
      runInAction(() => {
        f.keyRing.selectedKeyInfo = { id: "vault-b", type: "mnemonic" };
      });
      await f.tick();
      release(["cosmoshub"]);
      await (old as any);
      expect(f.store.enabledChainIdentifiers).toEqual(["osmosis"]);
      expect(f.store.lastSyncedEnabledChainsVaultId).toBe("vault-b");
    } finally {
      f.store.dispose();
    }
  });
  it.each([
    "enableChainInfoInUI",
    "disableChainInfoInUI",
    "toggleChainInfoInUI",
  ] as const)(
    "%s cannot apply an old vault's delayed mutation response to the new wallet",
    async (action) => {
      const f = await setup();
      const { runInAction } = await import("mobx");
      try {
        await f.store.waitUntilInitialized();
        let release!: (value: string[]) => void;
        const requested = jest.fn((vaultId: string) => {
          expect(vaultId).toBe("vault-a");
          return new Promise<string[]>((resolve) => {
            release = resolve;
          });
        });
        f.deferMutation(requested);
        const operation = f.store[action]("cosmoshub-4");
        expect(requested).toHaveBeenCalledTimes(1);
        runInAction(() => {
          f.keyRing.selectedKeyInfo = { id: "vault-b", type: "mnemonic" };
        });
        await f.tick();
        expect(f.store.enabledChainIdentifiers).toEqual(["osmosis"]);
        release(["old-wallet-only"]);
        await operation;
        expect(f.store.enabledChainIdentifiers).toEqual(["osmosis"]);
      } finally {
        f.store.dispose();
      }
    }
  );
  it("projects a concurrent newer selection and rejects the superseded ACK without persisting or rollback", async () => {
    const f = await setup();
    try {
      await f.store.waitUntilInitialized();
      f.supersede();
      await expect(f.store.selectChain("osmosis-1")).rejects.toThrow(
        "network_selection_superseded"
      );
      expect(f.store.selectedChainId).toBe("cosmoshub-4");
      expect(f.store.acceptedRevision).toBe(2);
      expect(
        f.saved.some(([key]) => key === "extension_last_view_chain_id")
      ).toBe(false);
    } finally {
      f.store.dispose();
    }
  });
  it("refreshes observed queries only on accepted post-endpoint projection and filters the actual root callback by current vault", async () => {
    const f = await setup();
    const { ObservableQuery } = await import("@keplr-wallet/stores");
    const { createSelectedVaultChainsCallback } = await import(
      "../../utils/network-surfaces-sync"
    );
    const { runInAction } = await import("mobx");
    const refresh = jest
      .spyOn(ObservableQuery, "refreshAllObserved")
      .mockImplementation(() => undefined);
    try {
      await f.store.waitUntilInitialized();
      await (f.store.setChainEndpoints("cosmoshub-4", "rpc", "rest") as any);
      expect(refresh).toHaveBeenCalledTimes(1);
      const callback = createSelectedVaultChainsCallback(
        f.keyRing,
        f.store as any
      );
      const before = f.calls.length;
      callback("vault-b");
      await f.tick();
      expect(f.calls).toHaveLength(before);
      runInAction(() => {
        f.keyRing.selectedKeyInfo = { id: "vault-b", type: "mnemonic" };
      });
      callback("vault-b");
      await f.tick();
      expect(f.store.enabledChainIdentifiers).toEqual(["osmosis"]);
      expect(f.store.lastSyncedEnabledChainsVaultId).toBe("vault-b");
    } finally {
      refresh.mockRestore();
      f.store.dispose();
    }
  });
  it("removeChainInfo ignores its deferred old registry response after actual add/select and pulls an atomic projection", async () => {
    const f = await setup();
    let release!: (value: unknown) => void;
    const removalResponse = new Promise((resolve) => {
      release = resolve;
    });
    const original = f.requester.sendMessage;
    let generation = 0;
    let removedRegistry: unknown;
    const send = jest
      .spyOn(f.requester, "sendMessage")
      .mockImplementation(async (port, message) => {
        const msg = message as any;
        if (msg.type() === "remove-suggested-chain-info") {
          const i = f.chains.findIndex(
            (entry) => entry.chainId === msg.chainId
          );
          f.chains.splice(i, 1);
          const j = f.modular.findIndex(
            (entry) => entry.chainId === msg.chainId
          );
          f.modular.splice(j, 1);
          generation += 1;
          removedRegistry = {
            chainInfos: [...f.chains],
            modularChainInfos: [...f.modular],
          };
          return removalResponse;
        }
        if (msg.type() === "suggest-chain-info") {
          f.chains.push(msg.chainInfo);
          f.modular.push({
            chainId: msg.chainInfo.chainId,
            chainName: msg.chainInfo.chainName,
            cosmos: msg.chainInfo,
          });
          generation += 1;
          return undefined;
        }
        const value = await original(port, msg);
        return msg.type() === "get-network-projection"
          ? { ...value, configGeneration: generation }
          : value;
      });
    try {
      await f.store.waitUntilInitialized();
      const removal = f.store.removeChainInfo("osmosis-1");
      await f.tick();
      await f.store.addCustomChainInfo(cosmos("juno-1"));
      await f.store.selectChain("juno-1");
      expect(f.store.selectedChainId).toBe("juno-1");
      release(removedRegistry);
      expect(await removal).toBe("applied");
      expect(f.store.selectedChainId).toBe("juno-1");
      expect(f.store.hasModularChain("juno-1")).toBe(true);
      expect(f.store.hasModularChain("osmosis-1")).toBe(false);
      expect(f.store.acceptedRevision).toBe(2);
    } finally {
      release(removedRegistry);
      send.mockRestore();
      f.store.dispose();
    }
  });
  it.each(["stale", "protocol", "generation"])(
    "removeChainInfo rejects a %s projection through its controller",
    async (invalid) => {
      const f = await setup();
      const original = f.requester.sendMessage;
      let reject = false;
      const send = jest
        .spyOn(f.requester, "sendMessage")
        .mockImplementation(async (port, message) => {
          const msg = message as any;
          if (msg.type() === "remove-suggested-chain-info") {
            reject = true;
            return { chainInfos: [], modularChainInfos: [] };
          }
          const value = await original(port, msg);
          if (msg.type() !== "get-network-projection") return value;
          return {
            ...value,
            configGeneration: reject && invalid === "generation" ? 1 : 2,
            selection:
              reject && invalid !== "generation"
                ? {
                    chainId:
                      invalid === "protocol" ? "osmosis-1" : "cosmoshub-4",
                    revision: invalid === "stale" ? 0 : 1,
                  }
                : value.selection,
          };
        });
      try {
        await f.store.waitUntilInitialized();
        await f.store.syncNetworkProjection();
        expect(await f.store.removeChainInfo("osmosis-1")).toBe(
          "retry-scheduled"
        );
        expect(f.store.selectedChainId).toBe("cosmoshub-4");
        expect(f.store.hasModularChain("osmosis-1")).toBe(true);
        expect(f.store.acceptedRevision).toBe(1);
      } finally {
        send.mockRestore();
        f.store.dispose();
      }
    }
  );
});

// Full startup boundary: actual namespaced KV, service, Router and UI store.
// Only extension storage, non-network UI messages and keyring are public fixtures.
describe("R1-C2 one-shot startup migration through actual runtime", () => {
  async function fixture(hint?: unknown, durable?: unknown, cardano = false) {
    const { ExtensionKVStore } = await import("@keplr-wallet/common");
    const {
      ChainsService,
      createChainsMigrationStores,
      NetworkAuthority,
      initializeChainsForRouting,
    } = await import("@keplr-wallet/background");
    const { init } = await import("@keplr-wallet/background/build/chains/init");
    const { Router } = await import("@keplr-wallet/router");
    const { ExtensionGuards } = await import("@keplr-wallet/router-extension");
    const { ChainStore } = await import("./index");
    const { DeferInitialQueryController } = await import(
      "@keplr-wallet/stores"
    );
    const { observable } = await import("mobx");
    const entries = [
      "cosmoshub-4",
      "osmosis-1",
      ...(cardano ? ["cardano-preview"] : []),
    ].map((chainId) => ({
      chainId,
      features: chainId === "cardano-preview" ? ["cardano"] : undefined,
      chainName: chainId,
      rpc: "https://rpc.example",
      rest: "https://rest.example",
      bip44: { coinType: 118 },
      bech32Config: {
        bech32PrefixAccAddr: "cosmos",
        bech32PrefixAccPub: "cosmospub",
        bech32PrefixValAddr: "cosmosvaloper",
        bech32PrefixValPub: "cosmosvaloperpub",
        bech32PrefixConsAddr: "cosmosvalcons",
        bech32PrefixConsPub: "cosmosvalconspub",
      },
      currencies: [
        { coinDenom: "ATOM", coinMinimalDenom: "uatom", coinDecimals: 6 },
      ],
      stakeCurrency: {
        coinDenom: "ATOM",
        coinMinimalDenom: "uatom",
        coinDecimals: 6,
      },
      feeCurrencies: [
        { coinDenom: "ATOM", coinMinimalDenom: "uatom", coinDecimals: 6 },
      ],
    }));
    const hintKey = "store_chains/extension_last_view_chain_id";
    const authorityKey = `chains-v2/${NetworkAuthority.SNAPSHOT_KV_KEY}`;
    const data: Record<string, unknown> = {
      "chains/extension_last_view_chain_id": "osmosis-1",
      "chains-v2/extension_last_view_chain_id": "osmosis-1",
    };
    if (hint !== undefined) data[hintKey] = hint;
    if (durable !== undefined) data[authorityKey] = durable;
    const reads: string[] = [];
    const writes: string[] = [];
    const messages: string[] = [];
    let failSave = false;
    let failRead = false;
    let migrationFault: "read" | "write" | undefined;
    const provider = {
      get: async (key: string) => {
        reads.push(key);
        if (migrationFault === "read" && key === "chains-v2/migration/v1")
          throw new Error("unrelated migration read");
        if (failRead && key === authorityKey)
          throw new Error("startup read failed");
        return { [key]: data[key] };
      },
      set: async (items: Record<string, unknown>) => {
        const keys = Object.keys(items);
        if (
          migrationFault === "write" &&
          keys.includes("chains-v2/migration/v1")
        )
          throw new Error("unrelated migration write");
        if (failSave && keys.includes(authorityKey))
          throw new Error("startup save failed");
        writes.push(...keys);
        Object.assign(data, JSON.parse(JSON.stringify(items)));
      },
      multiGet: async () => ({}),
    };
    // Retain the real ExtensionKVStore constructor/prefix/get/set behavior.
    class StorageFixture extends ExtensionKVStore {
      static install() {
        const previous = ExtensionKVStore.KVStoreProvider;
        ExtensionKVStore.KVStoreProvider = provider;
        return () => {
          ExtensionKVStore.KVStoreProvider = previous;
        };
      }
    }
    const restoreProvider = StorageFixture.install();
    const creator = (prefix: string) => new ExtensionKVStore(prefix);
    function background() {
      const service = new ChainsService(
        creator("chains-v2"),
        createChainsMigrationStores(creator),
        entries,
        [],
        {
          organizationName: "public",
          repoName: "unused",
          branchName: "unused",
        },
        { logEventIgnoreError: () => undefined } as never,
        { dispatchEvent: () => undefined } as never,
        undefined
      );
      class StartupRouter extends Router {
        protected attachHandler(): void {
          // Messages enter through send(), without a browser listener.
        }
        protected detachHandler(): void {
          // No browser listener was attached by this fixture.
        }
        send(msg: any): Promise<any> {
          return this.handleMessage(
            { type: msg.type(), msg: JSON.parse(JSON.stringify(msg)) },
            { id: "startup-wallet", url: "https://public.example" }
          ) as Promise<any>;
        }
      }
      const router = new StartupRouter((sender) => ({
        sender,
        isInternalMsg: sender.id === "startup-wallet",
        requestInteraction: async () => {
          throw new Error("Unexpected interaction");
        },
      }));
      router.addGuard(ExtensionGuards.checkMessageIsInternal);
      init(router, service, {} as never, {} as never);
      return {
        service,
        router,
        start: () =>
          router.listen("background", async () => {
            await initializeChainsForRouting(service, "init");
            await initializeChainsForRouting(service, "afterInit");
          }),
      };
    }
    const surfaces: InstanceType<typeof ChainStore>[] = [];
    function surface(bg: ReturnType<typeof background>) {
      const gate = new DeferInitialQueryController();
      const ready = jest.spyOn(gate, "ready");
      const requester: any = {
        sendMessage: async (_port: string, msg: any) => {
          messages.push(msg.type());
          if (msg.type() === "TryUpdateEnabledChainInfosMsg") return false;
          return bg.router.send(msg);
        },
      };
      const keyring: any = observable({
        selectedKeyInfo: undefined,
        status: "locked",
      });
      keyring.waitUntilInitialized = async () => undefined;
      const store = new ChainStore(
        creator("store_chains"),
        entries,
        requester,
        keyring,
        false,
        gate
      );
      surfaces.push(store);
      return { store, ready };
    }
    return {
      data,
      reads,
      writes,
      messages,
      hintKey,
      authorityKey,
      background,
      surface,
      migrationFault: (value: "read" | "write" | undefined) => {
        migrationFault = value;
      },
      failSave: (value: boolean) => {
        failSave = value;
      },
      failRead: (value: boolean) => {
        failRead = value;
      },
      close: () => {
        surfaces.forEach((store) => store.dispose());
        restoreProvider();
      },
    };
  }

  it.each(["read", "write"] as const)(
    "authority retry with migration %s failure keeps real UI and deferred queries closed",
    async (fault) => {
      const f = await fixture("osmosis-1");
      const bg = f.background();
      try {
        f.failRead(true);
        await bg.start();
        f.failRead(false);
        f.migrationFault(fault);
        const ui = f.surface(bg);
        await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
          "network_projection_not_ready"
        );
        expect(ui.store.projectionReady).toBe(false);
        expect(ui.ready).not.toHaveBeenCalled();
        expect(f.data[f.authorityKey]).toBeUndefined();
        await expect(ui.store.selectChain("cosmoshub-4")).rejects.toThrow(
          "network_projection_not_ready"
        );
        f.migrationFault(undefined);
        expect(await ui.store.syncNetworkProjection()).toBe("applied");
        await ui.store.waitUntilInitialized();
        expect(ui.store.selectedChainId).toBe("osmosis-1");
        expect(ui.ready).toHaveBeenCalledTimes(1);
        expect(f.data[f.authorityKey]).toMatchObject({
          chainId: "osmosis-1",
          revision: 1,
        });
      } finally {
        bg.router.unlisten();
        f.close();
      }
    }
  );

  it.each(["read", "save"] as const)(
    "routed %s startup failure stays closed and retries after real listen",
    async (fault) => {
      const f = await fixture("osmosis-1");
      const bg = f.background();
      const fail = fault === "read" ? f.failRead : f.failSave;
      try {
        fail(true);
        await bg.start();
        const { GetNetworkProjectionMsg } = await import(
          "@keplr-wallet/background"
        );
        await expect(
          bg.router.send(new GetNetworkProjectionMsg())
        ).rejects.toThrow(
          fault === "read" ? "startup read failed" : "startup save failed"
        );
        const ui = f.surface(bg);
        await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
          "network_projection_not_ready"
        );
        expect(ui.store.projectionReady).toBe(false);
        expect(ui.ready).not.toHaveBeenCalled();
        const count = f.messages.length;
        await expect(ui.store.selectChain("cosmoshub-4")).rejects.toThrow(
          "network_projection_not_ready"
        );
        await expect(
          ui.store.setChainEndpoints(
            "cosmoshub-4",
            "https://blocked.example",
            undefined
          )
        ).rejects.toThrow("network_projection_not_ready");
        expect(f.messages).toHaveLength(count);
        expect(f.data[f.authorityKey]).toBeUndefined();
        fail(false);
        // Every pull crosses the real router's initialization waiter.
        expect(await ui.store.syncNetworkProjection()).toBe("applied");
        await ui.store.waitUntilInitialized();
        expect(ui.store.selectedChainId).toBe("osmosis-1");
        expect(ui.store.acceptedRevision).toBe(1);
        expect(ui.ready).toHaveBeenCalledTimes(1);
        expect(f.data[f.authorityKey]).toMatchObject({
          chainId: "osmosis-1",
          revision: 1,
        });
        expect(f.writes.filter((key) => key === f.authorityKey)).toHaveLength(
          1
        );
        await ui.store.syncNetworkProjection();
        expect(ui.ready).toHaveBeenCalledTimes(1);
        expect(f.messages).not.toContain("select-selected-chain");
        expect(f.messages).not.toContain("set-chain-endpoints");
      } finally {
        bg.router.unlisten();
        f.close();
      }
    }
  );

  it("startup read recovery preserves committed Cardano selection and revision in real UI mirrors", async () => {
    const durable = { chainId: "cardano-preview", revision: 4 };
    const f = await fixture("osmosis-1", durable, true);
    const bg = f.background();
    try {
      f.failRead(true);
      await bg.start();
      const ui = f.surface(bg);
      await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
        "network_projection_not_ready"
      );
      expect(ui.store.projectionReady).toBe(false);
      expect(ui.store.acceptedRevision).toBe(0);
      expect(ui.ready).not.toHaveBeenCalled();
      f.failRead(false);
      expect(await ui.store.syncNetworkProjection()).toBe("applied");
      await ui.store.waitUntilInitialized();
      expect(ui.store.selectedChainId).toBe("cardano-preview");
      expect(ui.store.acceptedRevision).toBe(4);
      expect(ui.store.getChain("cardano-preview").features).toContain(
        "cardano"
      );
      expect(ui.ready).toHaveBeenCalledTimes(1);
      expect(f.data[f.authorityKey]).toMatchObject(durable);
      expect(f.reads).not.toContain(f.hintKey);
      expect(f.messages).not.toContain("select-selected-chain");
    } finally {
      bg.router.unlisten();
      f.close();
    }
  });

  it.each([
    [{ chainId: "cosmoshub-4", revision: 1.5 }, "invalid revision"],
    [
      { chainId: "cosmoshub-4", revision: 1, projection: { version: 2 } },
      "Invalid durable network projection",
    ],
  ] as const)(
    "corrupt durable authority %j returns finite routed errors without legacy overwrite",
    async (durable, error) => {
      const f = await fixture("osmosis-1", durable);
      const bg = f.background();
      try {
        await bg.start();
        const { GetNetworkProjectionMsg } = await import(
          "@keplr-wallet/background"
        );
        await expect(
          bg.router.send(new GetNetworkProjectionMsg())
        ).rejects.toThrow(error);
        const ui = f.surface(bg);
        await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
          "network_projection_not_ready"
        );
        expect(await ui.store.syncNetworkProjection()).toBe("retry-scheduled");
        expect(ui.store.projectionReady).toBe(false);
        expect(ui.ready).not.toHaveBeenCalled();
        expect(f.data[f.authorityKey]).toEqual(durable);
        expect(f.reads).not.toContain(f.hintKey);
        expect(f.writes).not.toContain(f.authorityKey);
      } finally {
        bg.router.unlisten();
        f.close();
      }
    }
  );

  it.each([
    [
      "valid durable",
      { chainId: "cosmoshub-4", revision: 9 },
      "cosmoshub-4",
      9,
    ],
    [
      "repaired durable",
      { chainId: "removed-1", revision: 9 },
      "cosmoshub-4",
      10,
    ],
  ])(
    "%s beats stale hint on first surface, second surface and restart",
    async (_label, durable, expectedId, revision) => {
      const f = await fixture("osmosis-1", durable);
      try {
        const bg = f.background();
        await bg.service.init();
        await bg.service.afterInit();
        const first = f.surface(bg);
        await first.store.waitUntilInitialized();
        const committed = JSON.stringify(f.data[f.authorityKey]);
        const count = f.writes.filter((key) => key === f.authorityKey).length;
        const second = f.surface(bg);
        await second.store.waitUntilInitialized();
        const restart = f.background();
        await restart.service.init();
        await restart.service.afterInit();
        const reopened = f.surface(restart);
        await reopened.store.waitUntilInitialized();
        for (const { store, ready } of [first, second, reopened]) {
          expect(store.selectedChainId).toBe(expectedId);
          expect(store.current.chainId).toBe(expectedId);
          expect(store.acceptedRevision).toBe(revision);
          expect(store.projectionReady).toBe(true);
          expect(ready).toHaveBeenCalledTimes(1);
        }
        expect(f.messages).not.toContain("set-selected-chain");
        expect(f.messages).not.toContain("select-selected-chain");
        expect(f.reads).not.toContain(f.hintKey);
        expect(JSON.stringify(f.data[f.authorityKey])).toBe(committed);
        expect(f.writes.filter((key) => key === f.authorityKey)).toHaveLength(
          count
        );
      } finally {
        f.close();
      }
    }
  );

  it.each([
    ["valid", "osmosis-1", "osmosis-1"],
    ["unknown", "unknown-1", "cosmoshub-4"],
    ["malformed", "!!!not-a-chain-id", "cosmoshub-4"],
    ["null", null, "cosmoshub-4"],
    ["object", { chainId: "osmosis-1" }, "cosmoshub-4"],
    ["number", 12, "cosmoshub-4"],
    ["empty", "", "cosmoshub-4"],
    ["missing", undefined, "cosmoshub-4"],
  ])(
    "absent snapshot consumes %s hint once, persists before UI ready and ignores changed hint on restart",
    async (_label, hint, expectedId) => {
      const f = await fixture(hint);
      try {
        const bg = f.background();
        await bg.service.init();
        await bg.service.afterInit();
        expect(f.data[f.authorityKey]).toMatchObject({
          chainId: expectedId,
          revision: 1,
        });
        expect(f.reads.filter((key) => key === f.hintKey)).toHaveLength(1);
        const first = f.surface(bg);
        await first.store.waitUntilInitialized();
        const committed = JSON.stringify(f.data[f.authorityKey]);
        f.data[f.hintKey] =
          expectedId === "osmosis-1" ? "cosmoshub-4" : "osmosis-1";
        const second = f.surface(bg);
        await second.store.waitUntilInitialized();
        const restart = f.background();
        await restart.service.init();
        await restart.service.afterInit();
        const reopened = f.surface(restart);
        await reopened.store.waitUntilInitialized();
        for (const { store, ready } of [first, second, reopened]) {
          expect(store.selectedChainId).toBe(expectedId);
          expect(store.acceptedRevision).toBe(1);
          expect(ready).toHaveBeenCalledTimes(1);
        }
        expect(f.messages).not.toContain("set-selected-chain");
        expect(f.messages).not.toContain("select-selected-chain");
        expect(f.reads.filter((key) => key === f.hintKey)).toHaveLength(1);
        expect(JSON.stringify(f.data[f.authorityKey])).toBe(committed);
        expect(f.writes.filter((key) => key === f.authorityKey)).toHaveLength(
          1
        );
        expect(f.writes).not.toContain(f.hintKey);
      } finally {
        f.close();
      }
    }
  );

  it("corrupt durable snapshot fails closed without consulting a valid legacy hint", async () => {
    const durable = { chainId: "cosmoshub-4", revision: 1.5 };
    const f = await fixture("osmosis-1", durable);
    try {
      const bg = f.background();
      await bg.service.init();
      await expect(bg.service.afterInit()).rejects.toThrow("invalid revision");
      const ui = f.surface(bg);
      await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
        "network_projection_not_ready"
      );
      expect(ui.store.projectionReady).toBe(false);
      expect(ui.store.acceptedRevision).toBe(0);
      expect(ui.ready).not.toHaveBeenCalled();
      expect(f.data[f.authorityKey]).toEqual(durable);
      expect(f.reads).not.toContain(f.hintKey);
      expect(f.writes).not.toContain(f.authorityKey);
      expect(f.messages).not.toContain("set-selected-chain");
      expect(f.messages).not.toContain("select-selected-chain");
    } finally {
      f.close();
    }
  });

  it("failed first save keeps actual UI closed; retry commits migration before releasing queries once", async () => {
    const f = await fixture("osmosis-1");
    try {
      const bg = f.background();
      await bg.service.init();
      f.failSave(true);
      await expect(bg.service.afterInit()).rejects.toThrow(
        "startup save failed"
      );
      const ui = f.surface(bg);
      await expect(ui.store.waitUntilInitialized()).rejects.toThrow(
        "network_projection_not_ready"
      );
      expect(ui.store.projectionReady).toBe(false);
      expect(ui.store.acceptedRevision).toBe(0);
      expect(ui.ready).not.toHaveBeenCalled();
      expect(f.data[f.authorityKey]).toBeUndefined();
      const count = f.messages.length;
      await expect(ui.store.selectChain("cosmoshub-4")).rejects.toThrow(
        "network_projection_not_ready"
      );
      expect(f.messages).toHaveLength(count);
      f.failSave(false);
      expect(await ui.store.syncNetworkProjection()).toBe("applied");
      await ui.store.waitUntilInitialized();
      await bg.service.afterInit();
      expect(ui.store.selectedChainId).toBe("osmosis-1");
      expect(ui.store.acceptedRevision).toBe(1);
      expect(ui.ready).toHaveBeenCalledTimes(1);
      expect(f.data[f.authorityKey]).toMatchObject({
        chainId: "osmosis-1",
        revision: 1,
      });
      expect(f.messages).not.toContain("set-selected-chain");
      expect(f.messages).not.toContain("select-selected-chain");
      expect(f.writes.filter((key) => key === f.authorityKey)).toHaveLength(1);
      await ui.store.syncNetworkProjection();
      expect(ui.ready).toHaveBeenCalledTimes(1);
      // Explicit user selection and last-view persistence still use their public API.
      await ui.store.selectChain("cosmoshub-4");
      expect(ui.store.current.chainId).toBe("cosmoshub-4");
      expect(ui.store.acceptedRevision).toBe(2);
      await ui.store.saveLastViewChainId();
      expect(f.data[f.hintKey]).toBe("cosmoshub-4");
      expect(f.data[f.authorityKey]).toMatchObject({
        chainId: "cosmoshub-4",
        revision: 2,
      });
      expect(
        f.messages.filter((type) => type === "set-selected-chain")
      ).toHaveLength(1);
    } finally {
      f.close();
    }
  });
});

// Use the real store, ChainsService and NetworkAuthority. Delay B's
// transport delivery so A's accepted generation cannot stand in for B's.
describe("endpoint mutation refresh ownership", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const tick = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };
  async function fixture() {
    const { ChainStore } = await import("./index");
    const { ChainsService } = await import("@keplr-wallet/background");
    const { MemoryKVStore } = await import("@keplr-wallet/common");
    const { Bech32Address } = await import("@keplr-wallet/cosmos");
    const { DeferInitialQueryController, ObservableQuery } = await import(
      "@keplr-wallet/stores"
    );
    const { observable } = await import("mobx");
    const currency = {
      coinDenom: "ATOM",
      coinMinimalDenom: "uatom",
      coinDecimals: 6,
    };
    const chain = {
      chainId: "cosmos-1",
      chainName: "Cosmos",
      rpc: "https://initial.example",
      rest: "https://rest.example",
      bip44: { coinType: 118 },
      bech32Config: Bech32Address.defaultBech32Config("cosmos"),
      currencies: [currency],
      stakeCurrency: currency,
      feeCurrencies: [currency],
    };
    const service = new ChainsService(
      new MemoryKVStore("endpoint-authority"),
      {
        kvStore: new MemoryKVStore("endpoint-legacy"),
        updaterKVStore: new MemoryKVStore("endpoint-updater"),
      },
      [chain],
      [],
      { organizationName: "unused", repoName: "unused", branchName: "unused" },
      { logEventIgnoreError: () => undefined } as never,
      { dispatchEvent: () => undefined } as never,
      undefined
    );
    const deliveredA = deferred();
    const deliveredB = deferred();
    const releaseA = deferred();
    const releaseB = deferred();
    let rejectA = false;
    let failPull = false;
    let stalePull = false;
    const initial = await service.getNetworkProjection();
    const requester: any = {
      sendMessage: async (_port: string, msg: any) => {
        switch (msg.type()) {
          case "get-network-projection":
            if (failPull) throw new Error("projection offline");
            return stalePull ? initial : service.getNetworkProjection();
          case "get-enabled-chain-identifiers":
            return ["cosmos"];
          case "get-token-scans":
            return {
              vaultId: "vault",
              tokenScans: [],
              tokenScansWithoutDismissed: [],
            };
          case "TryUpdateEnabledChainInfosMsg":
            return false;
          case "set-chain-endpoints":
          case "clear-chain-endpoints":
            if (msg.rpc === "https://a.example") {
              deliveredA.resolve();
              await releaseA.promise;
              if (rejectA) throw new Error("endpoint write failed");
            } else {
              deliveredB.resolve();
              await releaseB.promise;
            }
            if (msg.type() === "clear-chain-endpoints") {
              await service.clearEndpoint(msg.chainId);
            } else {
              await service.setEndpoint(msg.chainId, {
                rpc: msg.rpc,
                rest: msg.rest,
                evmRpc: msg.evmRpc,
              });
            }
            return {};
          default:
            throw new Error("unexpected " + msg.type());
        }
      },
    };
    const keyRing: any = observable({
      selectedKeyInfo: { id: "vault", type: "mnemonic" },
      status: "locked",
    });
    keyRing.waitUntilInitialized = async () => undefined;
    class TestStore extends ChainStore {
      get acceptedGeneration() {
        return this._acceptedConfigGeneration;
      }
    }
    const store = new TestStore(
      new MemoryKVStore("endpoint-ui"),
      [chain],
      requester,
      keyRing,
      false,
      new DeferInitialQueryController()
    );
    const seen: { rpc: string; generation: number }[] = [];
    const refresh = jest
      .spyOn(ObservableQuery, "refreshAllObserved")
      .mockImplementation(() => {
        seen.push({
          rpc: store.getChain(chain.chainId).rpc,
          generation: store.acceptedGeneration,
        });
      });
    await store.waitUntilInitialized();
    return {
      store,
      service,
      seen,
      deliveredA,
      deliveredB,
      releaseA,
      releaseB,
      rejectA: () => {
        rejectA = true;
      },
      failPull: (value: boolean) => {
        failPull = value;
      },
      stalePull: (value: boolean) => {
        stalePull = value;
      },
      close: () => {
        releaseA.resolve();
        releaseB.resolve();
        store.dispose();
        refresh.mockRestore();
      },
    };
  }

  it.each(["set", "reset"])(
    "refreshes final generation after overlapping set/%s",
    async (operation) => {
      const f = await fixture();
      try {
        const a = f.store.setChainEndpoints(
          "cosmos-1",
          "https://a.example",
          undefined
        );
        const b =
          operation === "set"
            ? f.store.setChainEndpoints(
                "cosmos-1",
                "https://b.example",
                undefined
              )
            : f.store.resetChainEndpoints("cosmos-1");
        await f.deliveredB.promise;
        f.releaseA.resolve();
        await a;
        expect(f.seen).toContainEqual({
          rpc: "https://a.example",
          generation: 1,
        });
        f.releaseB.resolve();
        await b;
        const rpc =
          operation === "set" ? "https://b.example" : "https://initial.example";
        expect(f.store.getChain("cosmos-1").rpc).toBe(rpc);
        expect(f.store.acceptedGeneration).toBe(2);
        expect((await f.service.getNetworkProjection()).configGeneration).toBe(
          2
        );
        expect(f.seen).toContainEqual({ rpc, generation: 2 });
        const count = f.seen.length;
        await f.store.syncNetworkProjection();
        expect(f.seen).toHaveLength(count);
      } finally {
        f.close();
      }
    }
  );

  it("an earlier write failure does not disarm a later pending mutation", async () => {
    const f = await fixture();
    try {
      f.rejectA();
      const a = f.store.setChainEndpoints(
        "cosmos-1",
        "https://a.example",
        undefined
      );
      const failure = expect(a).rejects.toThrow("endpoint write failed");
      const b = f.store.setChainEndpoints(
        "cosmos-1",
        "https://b.example",
        undefined
      );
      await f.deliveredB.promise;
      f.releaseA.resolve();
      await failure;
      expect(f.seen).toEqual([]);
      f.releaseB.resolve();
      await b;
      expect(f.seen).toEqual([{ rpc: "https://b.example", generation: 1 }]);
      await f.store.syncNetworkProjection();
      expect(f.seen).toHaveLength(1);
    } finally {
      f.close();
    }
  });

  it("retry recovery clears only A while B is still awaiting delivery", async () => {
    const f = await fixture();
    jest.useFakeTimers();
    try {
      const a = f.store.setChainEndpoints(
        "cosmos-1",
        "https://a.example",
        undefined
      );
      const b = f.store.setChainEndpoints(
        "cosmos-1",
        "https://b.example",
        undefined
      );
      await f.deliveredB.promise;
      f.failPull(true);
      f.releaseA.resolve();
      await a;
      expect(f.seen).toEqual([]);
      f.failPull(false);
      jest.advanceTimersByTime(250);
      await tick();
      expect(f.seen).toEqual([{ rpc: "https://a.example", generation: 1 }]);
      f.releaseB.resolve();
      await b;
      expect(f.seen).toContainEqual({
        rpc: "https://b.example",
        generation: 2,
      });
      const count = f.seen.length;
      await f.store.syncNetworkProjection();
      expect(f.seen).toHaveLength(count);
    } finally {
      f.close();
      jest.useRealTimers();
    }
  });

  it("keeps B armed through a rejected stale pull and failed pull until the scheduled retry accepts B", async () => {
    const f = await fixture();
    jest.useFakeTimers();
    try {
      const a = f.store.setChainEndpoints(
        "cosmos-1",
        "https://a.example",
        undefined
      );
      const b = f.store.setChainEndpoints(
        "cosmos-1",
        "https://b.example",
        undefined
      );
      await f.deliveredB.promise;
      f.releaseA.resolve();
      await a;
      const count = f.seen.length;
      f.stalePull(true);
      expect(await f.store.syncNetworkProjection()).toBe("retry-scheduled");
      expect(f.seen).toHaveLength(count);
      f.stalePull(false);
      f.failPull(true);
      f.releaseB.resolve();
      await b;
      expect(f.store.acceptedGeneration).toBe(1);
      expect(f.seen).toHaveLength(count);
      f.failPull(false);
      jest.advanceTimersByTime(250);
      await tick();
      expect(f.store.projectionReady).toBe(true);
      expect(f.seen).toContainEqual({
        rpc: "https://b.example",
        generation: 2,
      });
      const recovered = f.seen.length;
      await f.store.syncNetworkProjection();
      expect(f.seen).toHaveLength(recovered);
    } finally {
      f.close();
      jest.useRealTimers();
    }
  });
});
