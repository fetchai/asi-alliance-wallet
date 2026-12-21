/* Public package SDK check independent of the root lifecycle suite. */
const {
  createCardanoRuntimeLease,
  CardanoWalletManager,
} = require("@keplr-wallet/cardano");
const words = ("abandon ".repeat(23) + "art").split(" ");
test("provider-unavailable public derivation and signing refusal retain manager disposal guard", async () => {
  const lease = createCardanoRuntimeLease({
    chainId: "cardano-preview",
    authorityRevision: 1,
    runtimeGeneration: 1,
    authority: {
      getChainId: () => "cardano-preview",
      getRevision: () => 1,
      getRuntimeGeneration: () => 1,
    },
  });
  const manager = await CardanoWalletManager.create({
    mnemonicWords: words,
    network: "preview",
    blockfrostConfig: null,
    runtimeLease: lease,
  });
  const agent = manager.getKeyAgent();
  try {
    expect(await agent.derivePublicKey({ role: 0, index: 0 })).toMatch(
      /^[a-f0-9]{64}$/
    );
    await expect(agent.signBlob({ role: 0, index: 0 }, "abcd")).rejects.toThrow(
      "authorization required"
    );
    manager.dispose();
    await expect(
      agent.signBlob({ role: 0, index: 0 }, "abcd")
    ).rejects.toThrow();
    await expect(
      agent.derivePublicKey({ role: 0, index: 0 })
    ).rejects.toThrow();
    expect(lease.revoked).toBe(false); // Manager's own disposal must close its signer too.
  } finally {
    manager.dispose();
  }
});

const {
  createBlockfrostProviders,
} = require("@keplr-wallet/cardano/build/wallet/lib/providers");
const Bottleneck = require("bottleneck");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test("injected actual shared limiter remains usable after provider disposal", async () => {
  const shared = new Bottleneck({ maxConcurrent: 1 });
  const stop = jest.spyOn(shared, "stop"),
    disconnect = jest.spyOn(shared, "disconnect");
  try {
    const providers = createBlockfrostProviders({
      blockfrostConfig: {
        baseUrl: "https://provider.invalid",
        projectId: "public",
        rateLimiter: shared,
      },
      logger: console,
      chainName: "preview",
    });
    providers.dispose();
    providers.dispose();
    expect(stop).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    await expect(shared.schedule(async () => 7)).resolves.toBe(7);
  } finally {
    stop.mockRestore();
    disconnect.mockRestore();
    await shared.stop({ dropWaitingJobs: true });
    await shared.disconnect();
  }
});
test("provider constructor fault: before limiter creation nothing is owned, after limiter creation and on abort the owned heartbeat disconnects", async () => {
  const stop = jest.spyOn(Bottleneck.prototype, "stop"),
    disconnect = jest.spyOn(Bottleneck.prototype, "disconnect");
  try {
    // Fault path 1: the config getter throws on the FIRST projectId read, which
    // production performs while building the logger, i.e. BEFORE the owned
    // Bottleneck exists. There is nothing owned to stop/disconnect; the check
    // is that no heartbeat was leaked and no stop/disconnect was attempted.
    let beforeReads = 0;
    const faultBeforeLimiter = {
      baseUrl: "https://provider.invalid",
      get projectId() {
        beforeReads += 1;
        throw new Error("public provider config fault before limiter creation");
      },
    };
    expect(() =>
      createBlockfrostProviders({
        blockfrostConfig: faultBeforeLimiter,
        logger: console,
      })
    ).toThrow("public provider config fault before limiter creation");
    await delay(10);
    expect(beforeReads).toBe(1);
    expect(stop).toHaveBeenCalledTimes(0);
    expect(disconnect).toHaveBeenCalledTimes(0);

    // Fault path 2: the first read succeeds (logger), the owned limiter is
    // created, and the next read (Blockfrost client config) throws. The
    // constructor catch must release the limiter created before the fault.
    let afterReads = 0;
    const faultAfterLimiter = {
      baseUrl: "https://provider.invalid",
      get projectId() {
        afterReads += 1;
        if (afterReads > 1)
          throw new Error(
            "public provider config fault after limiter creation"
          );
        return "public";
      },
    };
    expect(() =>
      createBlockfrostProviders({
        blockfrostConfig: faultAfterLimiter,
        logger: console,
      })
    ).toThrow("public provider config fault after limiter creation");
    await delay(10);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);

    // Abort path: an owned provider set disposed via lease revoke disconnects
    // its heartbeat, and the disposal is idempotent.
    const lease = createCardanoRuntimeLease({
      chainId: "cardano-preview",
      authorityRevision: 1,
      runtimeGeneration: 1,
      authority: {
        getChainId: () => "cardano-preview",
        getRevision: () => 1,
        getRuntimeGeneration: () => 1,
      },
    });
    const providers = createBlockfrostProviders({
      blockfrostConfig: {
        baseUrl: "https://provider.invalid",
        projectId: "public",
      },
      logger: console,
      runtimeLease: lease,
    });
    lease.revoke("public pending owner changed");
    providers.dispose();
    providers.dispose();
    await delay(10);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(disconnect).toHaveBeenCalledTimes(2);
  } finally {
    stop.mockRestore();
    disconnect.mockRestore();
  }
});

test("queued actual shared limiter refuses HTTP after lease revoke", async () => {
  const shared = new Bottleneck({ maxConcurrent: 1 });
  let release, announce;
  const started = new Promise((r) => (announce = r));
  const blocker = shared.schedule(
    () =>
      new Promise((r) => {
        release = r;
        announce();
      })
  );
  await started;
  const lease = createCardanoRuntimeLease({
    chainId: "cardano-preview",
    authorityRevision: 1,
    runtimeGeneration: 1,
    authority: {
      getChainId: () => "cardano-preview",
      getRevision: () => 1,
      getRuntimeGeneration: () => 1,
    },
  });
  let revoked = false;
  const calls = [];
  const http = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      calls.push({ url: String(url), afterRevoke: revoked });
      return new Response(JSON.stringify({ is_healthy: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  const logger = { debug() {}, info() {}, warn() {}, error() {}, trace() {} };
  const providers = createBlockfrostProviders({
    blockfrostConfig: {
      baseUrl: "https://provider.invalid",
      projectId: "public",
      rateLimiter: shared,
    },
    logger,
    runtimeInstanceId: "review-C2-runtime",
    runtimeLease: lease,
  });
  try {
    const pending = providers.networkInfoProvider.healthCheck();
    for (let n = 0; n < 100 && shared.queued() === 0; n++)
      await new Promise((r) => setTimeout(r, 2));
    expect(shared.queued()).toBe(1);
    expect(calls).toEqual([]);
    lease.revoke("review switched owner");
    revoked = true;
    providers.dispose();
    release();
    await blocker;
    const outcome = await pending;
    const unrelated = await shared.schedule(async () => 7);
    expect(calls).toEqual([]);
    expect(outcome.ok).toBe(false);
    expect(unrelated).toBe(7);
  } finally {
    release();
    providers.dispose();
    http.mockRestore();
    await shared.stop({ dropWaitingJobs: true });
    await shared.disconnect();
  }
});

test("full-wallet approved real SDK signature then manager-own disposal revokes retained SDK draft", async () => {
  const {
    unlocked,
    installHttp,
    password,
  } = require("./cardano-transaction-fixture.cjs");
  const http = installHttp();
  let fault, capture, validation;
  try {
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    const service = f.root.cardanoService,
      manager = service.getManager();
    const to = (await manager.getAddresses())[0].address;
    let tx, cbor;
    const build = manager.buildSendAdaTxDraftOutcome.bind(manager);
    capture = jest
      .spyOn(manager, "buildSendAdaTxDraftOutcome")
      .mockImplementation(async (...args) => {
        const result = await build(...args);
        tx = result.tx;
        return result;
      });
    const validate = manager.validateSendSignedTransaction.bind(manager);
    validation = jest
      .spyOn(manager, "validateSendSignedTransaction")
      .mockImplementation(async (...args) => {
        const result = await validate(...args);
        cbor = result.cbor;
        return result;
      });
    const draft = await service.buildSendAdaTxDraft({
      to,
      amount: "2000000",
      chainId: "cardano-preview",
    });
    const approval = await service.requestSendAdaTxDraftApproval(
      draft.draftId,
      "cardano-preview"
    );
    fault = jest
      .spyOn(f.stores.get("cardano.outgoing.v1"), "set")
      .mockRejectedValueOnce(new Error("SDK01 journal fixture fault"));
    await expect(
      service.confirmSendAdaTxDraft({
        approvalId: approval.approvalId,
        expectedSummaryHash: approval.summaryHash,
        expectedPayloadHash: approval.payloadHash,
        password,
        chainId: "cardano-preview",
      })
    ).rejects.toThrow("SDK01 journal fixture fault");
    const oracle = require("./cardano-transaction-oracle.cjs").inspectSigned(
      cbor
    );
    expect(oracle.txId).toBe(approval.bodyHash);
    await expect(tx.sign()).rejects.toThrow("authorization required");
    manager.dispose();
    await expect(tx.sign()).rejects.toThrow(
      /cardano_runtime_inactive|Cardano runtime inactive/
    );
    expect(http.posts).toEqual([]);
  } finally {
    fault?.mockRestore();
    capture?.mockRestore();
    validation?.mockRestore();
    await http.cleanup();
  }
});
