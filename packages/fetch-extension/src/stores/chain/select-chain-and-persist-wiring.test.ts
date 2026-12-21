import {
  applyNetworkProjectionBundle,
  armEndpointsQueryRefresh,
  createEndpointsQueryRefreshLatch,
  createNetworkProjectionController,
  createProjectionHydrationGate,
  noteEndpointsMutationSyncOutcome,
  shouldRefreshQueriesOnAcceptedApply,
} from "@keplr-wallet/common/build/network-projection";
import { selectChainAndPersistWiring } from "./select-chain-and-persist-wiring";

async function runGenerator(
  iterator: IterableIterator<unknown>
): Promise<unknown> {
  let next = iterator.next();

  while (!next.done) {
    try {
      const resolved = await next.value;
      next = (iterator as any).next(resolved);
    } catch (error) {
      if (!iterator.throw) {
        throw error;
      }
      next = (iterator as any).throw(error);
    }
  }

  return next.value;
}

describe("selectChainAndPersistWiring", () => {
  it("ack success -> syncProjection applied -> persist", async () => {
    const calls: string[] = [];

    await runGenerator(
      selectChainAndPersistWiring(
        {
          sendSelectSelectedChain: async (chainId: string) => {
            calls.push(`ack:${chainId}`);
            return { chainId, revision: 1 };
          },
          syncProjection: async () => {
            calls.push("sync");
            return "applied";
          },
          saveLastViewChainId: async () => {
            calls.push("persist");
          },
        },
        "fetchhub-4"
      )
    );

    expect(calls).toEqual(["ack:fetchhub-4", "sync", "persist"]);
  });

  it("ack failure -> sync and persist not called", async () => {
    const calls: string[] = [];

    await expect(
      runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async () => {
              calls.push("ack:fail");
              throw new Error("ack failed");
            },
            syncProjection: async () => {
              calls.push("sync");
              return "applied";
            },
            saveLastViewChainId: async () => {
              calls.push("persist");
            },
          },
          "fetchhub-4"
        )
      )
    ).rejects.toThrow("ack failed");

    expect(calls).toEqual(["ack:fail"]);
  });

  it("ack success with retry-scheduled does not fail switch and skips persist", async () => {
    const calls: string[] = [];
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    await runGenerator(
      selectChainAndPersistWiring(
        {
          sendSelectSelectedChain: async (chainId: string) => {
            calls.push(`ack:${chainId}`);
            return { chainId, revision: 1 };
          },
          syncProjection: async () => {
            calls.push("sync");
            return "retry-scheduled";
          },
          saveLastViewChainId: async () => {
            calls.push("persist");
          },
        },
        "fetchhub-4"
      )
    );

    expect(calls).toEqual(["ack:fetchhub-4", "sync"]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("projection sync scheduled retry"),
      expect.any(String)
    );
    warn.mockRestore();
  });

  it("ack success + persist failure still resolves", async () => {
    const calls: string[] = [];
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async (chainId: string) => {
              calls.push(`ack:${chainId}`);
              return { chainId, revision: 1 };
            },
            syncProjection: async () => {
              calls.push("sync");
              return "applied";
            },
            saveLastViewChainId: async () => {
              calls.push("persist");
              throw new Error("persist failed");
            },
          },
          "fetchhub-4"
        )
      )
    ).resolves.toBeUndefined();

    expect(calls).toEqual(["ack:fetchhub-4", "sync", "persist"]);
    warn.mockRestore();
  });
});

// Real generic modules composed at the wiring boundary. The background transport
// and production ChainStore/root integration are separate prerequisites.
describe("select wiring with the real projection controller and gates", () => {
  it("awaits ACK then applies, hydrates, refreshes and persists", async () => {
    const calls: string[] = [];
    let local = { chainId: "cosmoshub-4", revision: 0 };
    let registry: readonly { chainId: string }[] = [];
    const latch = createEndpointsQueryRefreshLatch();
    armEndpointsQueryRefresh(latch);
    const gate = createProjectionHydrationGate({
      releaseInitialQueries: () => calls.push("hydrate"),
      setInitializing: () => calls.push("initialized"),
    });
    const controller = createNetworkProjectionController({
      pullBundle: async () => ({
        configGeneration: 0,
        selection: { chainId: "eip155:1", revision: 2 },
        chainInfos: [
          { chainId: "cosmoshub-4" },
          { chainId: "eip155:1" },
          { chainId: "bip122:000000000019d6689c085ae165831e93" },
          { chainId: "starknet:SN_MAIN" },
        ],
      }),
      applyBundle: (bundle) => {
        const decision = applyNetworkProjectionBundle(
          {
            getLocalSnapshot: () => local,
            setLocalSnapshot: (snapshot) => {
              local = snapshot;
            },
            setChainInfos: (infos) => {
              registry = infos;
              calls.push("apply");
            },
          },
          bundle
        );
        if (decision === "stale" || decision === "protocol-violation") {
          return "rejected";
        }
        gate.onPullSucceeded();
        if (shouldRefreshQueriesOnAcceptedApply(latch)) calls.push("refresh");
        return "accepted";
      },
    });
    try {
      await runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async (chainId) => {
              calls.push("ack");
              return { chainId, revision: 2 };
            },
            syncProjection: async () => {
              const outcome = await controller.syncNow();
              noteEndpointsMutationSyncOutcome(latch, outcome);
              return outcome;
            },
            saveLastViewChainId: async () => {
              calls.push("persist");
            },
          },
          "eip155:1"
        )
      );
      expect(calls).toEqual([
        "ack",
        "apply",
        "hydrate",
        "initialized",
        "refresh",
        "persist",
      ]);
      expect(local).toEqual({ chainId: "eip155:1", revision: 2 });
      expect(registry).toHaveLength(4);
      expect(controller.projectionReady).toBe(true);
      expect(gate.hasReleasedInitialQueries).toBe(true);
      expect(latch.pending).toBe(false);
    } finally {
      controller.dispose();
    }
  });

  it("failed authoritative hydration keeps readiness closed and local state intact", async () => {
    let local = { chainId: "cosmoshub-4", revision: 0 };
    const releaseInitialQueries = jest.fn();
    const persist = jest.fn(async () => {});
    const gate = createProjectionHydrationGate({
      releaseInitialQueries,
      setInitializing: jest.fn(),
    });
    const apply = jest.fn(
      (bundle: {
        configGeneration: 0;
        selection: { chainId: string; revision: number };
        chainInfos: { chainId: string }[];
      }) => {
        const decision = applyNetworkProjectionBundle(
          {
            getLocalSnapshot: () => local,
            setLocalSnapshot: (snapshot) => {
              local = snapshot;
            },
            setChainInfos: () => {},
          },
          bundle
        );
        if (decision === "stale" || decision === "protocol-violation")
          return "rejected" as const;
        gate.onPullSucceeded();
        return "accepted" as const;
      }
    );
    const controller = createNetworkProjectionController({
      pullBundle: async () => {
        throw new Error("authority hydration failed");
      },
      applyBundle: apply,
      schedule: () => ({ cancel: () => {} }),
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runGenerator(
        selectChainAndPersistWiring(
          {
            sendSelectSelectedChain: async (chainId) => ({
              chainId,
              revision: 2,
            }),
            syncProjection: () => controller.syncNow(),
            saveLastViewChainId: persist,
          },
          "eip155:1"
        )
      );
      expect(controller.projectionReady).toBe(false);
      expect(gate.hasReleasedInitialQueries).toBe(false);
      expect(releaseInitialQueries).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
      expect(local).toEqual({ chainId: "cosmoshub-4", revision: 0 });
    } finally {
      controller.dispose();
      warn.mockRestore();
    }
  });
});
