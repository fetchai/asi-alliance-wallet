process.env.BLOCKFROST_PROJECT_ID_PREVIEW = "public-synthetic-project";
process.env.BLOCKFROST_URL_PREVIEW = "https://provider.invalid/api/v0";
const { webcrypto } = require("node:crypto");
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const { MemoryKVStore } = require("@keplr-wallet/common");
const { Bech32Address } = require("@keplr-wallet/cosmos");
const {
  init,
  IsCardanoReadyMsg,
  NewMnemonicKeyMsg,
  SelectKeyRingMsg,
  DeleteKeyRingMsg,
  LockKeyRingMsg,
  UnlockKeyRingMsg,
  UpdateAutoLockAccountDurationMsg,
  StartAutoLockMonitoringMsg,
  SetLockOnSleepMsg,
} = require("@keplr-wallet/background");
const {
  ExtensionRouter,
  ExtensionGuards,
  InExtensionMessageRequester,
} = require("@keplr-wallet/router-extension");
const { CardanoWalletManager } = require("@keplr-wallet/cardano");
const { runInAction } = require("mobx");
const words = "abandon ".repeat(23) + "art",
  password = "public-cardano-root-password";
const hd = { account: 0, change: 0, addressIndex: 0 };
const turn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const currency = {
  coinDenom: "ADA",
  coinMinimalDenom: "lovelace",
  coinDecimals: 6,
};
const chain = (n) => ({
  chainId: `cardano-${n}`,
  chainName: n,
  features: ["cardano"],
  rpc: "https://provider.invalid",
  rest: "https://provider.invalid",
  bip44: { coinType: 1815 },
  bech32Config: Bech32Address.defaultBech32Config("addr"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
});
let roots = [],
  fetchSpy,
  stopSpy,
  http;
const pendingLimiterStops = [];
beforeAll(() => {
  // Observe and await actual owned limiter shutdown, without changing its work.
  const Bottleneck = require("bottleneck");
  const originalStop = Bottleneck.prototype.stop;
  stopSpy = jest
    .spyOn(Bottleneck.prototype, "stop")
    .mockImplementation(function (...args) {
      const stopped = originalStop.apply(this, args);
      pendingLimiterStops.push(stopped);
      return stopped;
    });
  // Uses deterministic real provider responses for approved transactions.
  http = require("./cardano-transaction-fixture.cjs").installHttp({
    observeStops: false,
  });
  fetchSpy = http.fetchSpy;
});
afterEach(async () => {
  for (const { root, router } of roots.splice(0)) {
    root.dispose();
    root.phishingListService.stop();
    router.unlisten();
  }
  await Promise.allSettled(pendingLimiterStops.splice(0));
  await turn();
});
afterAll(async () => {
  await http.cleanup();
  stopSpy.mockRestore();
});
async function setup({ failVault = false, failAuthority = false } = {}) {
  const listeners = new Set(),
    stores = new Map();
  globalThis.location = {
    origin: "https://extension.invalid",
    href: "https://extension.invalid/background.html",
  };
  globalThis.browser = {
    runtime: {
      id: "public-cardano-root",
      getManifest: () => ({ version: "0.0.0" }),
      getURL: (path) => `https://extension.invalid/${path}`,
      onMessage: {
        addListener: (f) => listeners.add(f),
        removeListener: (f) => listeners.delete(f),
      },
      sendMessage: async (message) => {
        if (!message.port) return;
        for (const listener of listeners) {
          const result = listener(message, {
            url: location.href,
            id: "public-cardano-root",
          });
          if (result) return await result;
        }
      },
    },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: {
      getAll: async () => [],
      onCreated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
  };
  const router = new ExtensionRouter(() => ({
    isInternalMsg: true,
    requestInteraction: async () => {
      throw new Error("Unexpected interaction");
    },
  }));
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  const requester = new InExtensionMessageRequester();
  let deviceLock;
  const root = init(
    router,
    (prefix) => {
      if (!stores.has(prefix))
        stores.set(
          prefix,
          new MemoryKVStore(`cardano-root-${Math.random()}-${prefix}`)
        );
      const store = stores.get(prefix);
      if (failAuthority && prefix === "chains-v2")
        store.get = async () => {
          throw new Error("authority hydration fault");
        };
      if (failVault && prefix === "vault")
        store.get = async () => {
          throw new Error("hydration fault");
        };
      return store;
    },
    { sendMessage: async () => undefined },
    undefined,
    [
      chain("preview"),
      chain("preprod"),
      {
        ...chain("cosmos"),
        chainId: "cosmoshub-4",
        features: [],
        bip44: { coinType: 118 },
        bech32Config: Bech32Address.defaultBech32Config("cosmos"),
      },
    ],
    [],
    [],
    [],
    {},
    [],
    { organizationName: "public", repoName: "public", branchName: "public" },
    { create: async () => undefined },
    (callback) => {
      deviceLock = callback;
    },
    "https://blocklist.invalid",
    { commonCrypto: {}, getDisabledChainIdentifiers: async () => [] },
    { platform: "extension", mobileOS: "" },
    true,
    "https://tokens.invalid"
  );
  roots.push({ root, router, stores });
  const ready = router.listen("background", root.initFn);
  return {
    root,
    router,
    ready,
    stores,
    send: (msg) => requester.sendMessage("background", msg),
    deviceLock: () => deviceLock?.(),
  };
}
async function unlocked() {
  const fixture = await setup();
  await fixture.ready;
  await fixture.root.chainsService.selectChainWithAck("cardano-preview");
  const created = await fixture.send(
    new NewMnemonicKeyMsg(words, hd, "public A", password)
  );
  return { ...fixture, id: created.vaultId };
}
// Every retained draft first passes real password/approval/SDK signing.
// A synthetic journal write fault stops before intent persistence/dispatch, leaving no spend.
// The original lifecycle action is then exercised against that exact retained SDK draft.
async function retainedApprovedSigner(root, userPassword = password) {
  const manager = root.cardanoService.getManager();
  const publicAgent = manager.getKeyAgent();
  await expect(
    publicAgent.signBlob({ role: 0, index: 0 }, "abcd")
  ).rejects.toThrow();
  const to = (await manager.getAddresses())[0].address;
  let tx, cbor;
  const originalBuild = manager.buildSendAdaTxDraftOutcome.bind(manager);
  const build = jest
    .spyOn(manager, "buildSendAdaTxDraftOutcome")
    .mockImplementation(async (...args) => {
      const result = await originalBuild(...args);
      tx = result.tx;
      return result;
    });
  const originalValidation =
    manager.validateSendSignedTransaction.bind(manager);
  const validation = jest
    .spyOn(manager, "validateSendSignedTransaction")
    .mockImplementation(async (...args) => {
      const result = await originalValidation(...args);
      cbor = result.cbor;
      return result;
    });
  const store = roots
    .find((r) => r.root === root)
    .stores.get("cardano.outgoing.v1");
  let fault;
  try {
    const draft = await root.cardanoService.buildSendAdaTxDraft({
      to,
      amount: "2000000",
      chainId: "cardano-preview",
    });
    const approval = await root.cardanoService.requestSendAdaTxDraftApproval(
      draft.draftId,
      "cardano-preview"
    );
    fault = jest
      .spyOn(store, "set")
      .mockRejectedValueOnce(new Error("predispatch journal fixture fault"));
    await expect(
      root.cardanoService.confirmSendAdaTxDraft({
        approvalId: approval.approvalId,
        expectedSummaryHash: approval.summaryHash,
        expectedPayloadHash: approval.payloadHash,
        password: userPassword,
        chainId: "cardano-preview",
      })
    ).rejects.toThrow("predispatch journal fixture fault");
    expect(cbor).toMatch(/^[a-f0-9]+$/);
    const oracle = require("./cardano-transaction-oracle.cjs").inspectSigned(
      cbor,
      root.cardanoService.getOwner().accountIndex
    );
    expect(oracle.txId).toBe(approval.bodyHash);
    expect(http.posts).toEqual([]);
    // The consumed permit denies while active; revocation must hit a different guard.
    await expect(tx.sign()).rejects.toThrow("authorization required");
    return {
      tx,
      publicAgent,
      activeSignature: Buffer.from(
        oracle.transaction.witness_set().vkeys().get(0).signature().to_bytes()
      ).toString("hex"),
    };
  } finally {
    fault?.mockRestore();
    build.mockRestore();
    validation.mockRestore();
  }
}
const sign = (retained) => retained.tx.sign();

test("actual public root hydrates before readiness and stays lazy through create/import", async () => {
  const { root, router, send, id } = await unlocked();
  expect(router.isInitialized).toBe(true);
  expect(root.keyRingService.selectedVaultId).toBe(id);
  expect(root.cardanoService.getManager()).toBeUndefined();
  expect(await send(new IsCardanoReadyMsg())).toBe(false);
  expect(Object.keys(root.cardanoService.getOwner()).sort()).toEqual(
    [
      "bootId",
      "vaultId",
      "accountIndex",
      "fullChainId",
      "authorityRevision",
      "vaultSessionEpoch",
      "selectionEpoch",
      "runtimeGeneration",
      "configGeneration",
    ].sort()
  );
  const before = root.cardanoService.getOwner();
  await send(new NewMnemonicKeyMsg(words, { ...hd, account: 1 }, "public B"));
  expect(root.cardanoService.getOwner().vaultId).not.toBe(before.vaultId);
  expect(root.cardanoService.getOwner().selectionEpoch).toBeGreaterThan(
    before.selectionEpoch
  );
});
test("actual hydration failure rejects router readiness", async () => {
  const { ready, router } = await setup({ failVault: true });
  await expect(ready).rejects.toThrow("hydration fault");
  expect(router.isInitialized).toBe(false);
});
test("real SDK parallel ensures share completion, lock revokes retained agent signing", async () => {
  const { root, send } = await unlocked();
  const managerCreate = jest.spyOn(CardanoWalletManager, "create");
  try {
    await Promise.all([
      root.cardanoService.ensureReady(),
      root.cardanoService.ensureReady(),
      root.cardanoService.ensureReady(),
    ]);
    expect(managerCreate).toHaveBeenCalledTimes(1);
    const manager = root.cardanoService.getManager(),
      agent = await retainedApprovedSigner(root);
    expect(agent.activeSignature).toHaveLength(128);
    const locked = send(new LockKeyRingMsg());
    await locked;
    expect(manager.isDisposed()).toBe(true);
    await expect(sign(agent)).rejects.toThrow(
      /cardano_runtime_inactive|Cardano runtime inactive/
    );
    await send(new UnlockKeyRingMsg(password));
    expect(root.cardanoService.getManager()).toBeUndefined();
  } finally {
    managerCreate.mockRestore();
  }
});
test("actual same-action A B A does not revive old grant; same-network config revokes signing", async () => {
  const { root, send, id } = await unlocked();
  const b = await send(new NewMnemonicKeyMsg(words, hd, "public B"));
  await send(new SelectKeyRingMsg(id));
  await root.cardanoService.ensureReady();
  const first = await retainedApprovedSigner(root),
    owner = root.cardanoService.getOwner();
  expect(first.activeSignature).toHaveLength(128);
  let away, back;
  runInAction(() => {
    away = root.keyRingService.selectKeyRing(b.vaultId);
    back = root.keyRingService.selectKeyRing(id);
  });
  await Promise.all([away, back]);
  await expect(sign(first)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  expect(root.cardanoService.getOwner().selectionEpoch).toBeGreaterThan(
    owner.selectionEpoch
  );
  await root.cardanoService.ensureReady();
  const next = await retainedApprovedSigner(root),
    before = root.cardanoService.getOwner();
  await root.chainsService.setEndpoint("cardano-preview", {
    rpc: "https://new-provider.invalid",
  });
  expect(root.cardanoService.getOwner().authorityRevision).toBe(
    before.authorityRevision
  );
  expect(root.cardanoService.getOwner().configGeneration).toBeGreaterThan(
    before.configGeneration
  );
  await expect(sign(next)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
});
test("late actual manager after delete disposes itself and new winner survives old cleanup", async () => {
  const { root, send, id } = await unlocked();
  const gate = deferred(),
    created = deferred();
  let late;
  const original = CardanoWalletManager.create.bind(CardanoWalletManager);
  const controlled = jest
    .spyOn(CardanoWalletManager, "create")
    .mockImplementationOnce(async (options) => {
      late = await original(options);
      created.resolve();
      await gate.promise;
      return late;
    });
  try {
    const oldFlight = root.cardanoService.ensureReady();
    const rejected = expect(oldFlight).rejects.toThrow();
    await created.promise;
    await send(new DeleteKeyRingMsg(id, password));
    await send(
      new NewMnemonicKeyMsg(words, hd, "public replacement", password)
    );
    const winner = root.cardanoService.ensureReady();
    gate.resolve();
    await rejected;
    await winner;
    expect(late.isDisposed()).toBe(true);
    const current = root.cardanoService.getManager();
    expect(current).not.toBe(late);
    expect(
      root.cardanoService.disposeRuntimeIfInstance(late.getRuntimeInstanceId())
    ).toBe(false);
    expect(root.cardanoService.getManager()).toBe(current);
  } finally {
    gate.resolve();
    controlled.mockRestore();
  }
});
test("password change and real authority command invalidate retained agent", async () => {
  const { root } = await unlocked();
  await root.cardanoService.ensureReady();
  const first = await retainedApprovedSigner(root);
  await root.vaultService.changeUserPassword(password, password + "-new");
  await expect(sign(first)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await root.cardanoService.ensureReady();
  const second = await retainedApprovedSigner(root, password + "-new");
  await root.chainsService.selectChainWithAck("cardano-preprod");
  await expect(sign(second)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
});

test("actual SDK wallet attaches with controlled external HTTP and shutdown stops polling", async () => {
  const priorKey = process.env.BLOCKFROST_PROJECT_ID_PREVIEW,
    priorUrl = process.env.BLOCKFROST_URL_PREVIEW;
  process.env.BLOCKFROST_PROJECT_ID_PREVIEW = "public-synthetic-project";
  process.env.BLOCKFROST_URL_PREVIEW = "https://provider.invalid/api/v0";
  const activeIntervals = new Map();
  const nativeInterval = globalThis.setInterval,
    nativeClear = globalThis.clearInterval;
  const intervalSpy = jest
    .spyOn(globalThis, "setInterval")
    .mockImplementation((...args) => {
      const handle = nativeInterval(...args);
      activeIntervals.set(handle, {
        delay: args[1],
        stack: new Error("interval owner").stack,
        handle,
      });
      return handle;
    });
  const clearSpy = jest
    .spyOn(globalThis, "clearInterval")
    .mockImplementation((handle) => {
      activeIntervals.delete(handle);
      return nativeClear(handle);
    });
  try {
    const { root, send } = await unlocked();
    await root.cardanoService.ensureReady();
    const manager = root.cardanoService.getManager();
    expect(manager.hasWallet()).toBe(true);
    expect(manager.getRuntimeStatus()).toBe("ready");
    expect(await send(new IsCardanoReadyMsg())).toBe(true);
    const agent = await retainedApprovedSigner(root);
    expect(agent.activeSignature).toHaveLength(128);
    await send(new LockKeyRingMsg());
    expect(manager.isDisposed()).toBe(true);
    await expect(sign(agent)).rejects.toThrow(
      /cardano_runtime_inactive|Cardano runtime inactive/
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    const calls = fetchSpy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(fetchSpy.mock.calls.length).toBe(calls);
    expect(
      Array.from(activeIntervals.values()).map(({ delay, stack, handle }) => ({
        delay,
        stack,
        destroyed: handle._destroyed,
      }))
    ).toEqual([]);
  } finally {
    intervalSpy.mockRestore();
    clearSpy.mockRestore();
    if (priorKey === undefined)
      delete process.env.BLOCKFROST_PROJECT_ID_PREVIEW;
    else process.env.BLOCKFROST_PROJECT_ID_PREVIEW = priorKey;
    if (priorUrl === undefined) delete process.env.BLOCKFROST_URL_PREVIEW;
    else process.env.BLOCKFROST_URL_PREVIEW = priorUrl;
  }
});

test("nonselected and selected deletion preserve retained vaults, final clearAll revokes", async () => {
  const { root, send, id } = await unlocked();
  const b = await send(
    new NewMnemonicKeyMsg(words, { ...hd, account: 1 }, "public B")
  );
  await send(new SelectKeyRingMsg(id));
  await root.cardanoService.ensureReady();
  const first = await retainedApprovedSigner(root);
  await send(new DeleteKeyRingMsg(b.vaultId, password));
  await expect(sign(first)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  expect(root.keyRingService.selectedVaultId).toBe(id);
  expect(root.vaultService.isLocked).toBe(false);
  const c = await send(new NewMnemonicKeyMsg(words, hd, "public C"));
  await root.cardanoService.ensureReady();
  const next = await retainedApprovedSigner(root);
  await send(new DeleteKeyRingMsg(c.vaultId, password));
  await expect(sign(next)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  expect(root.keyRingService.selectedVaultId).toBe(id);
  await root.cardanoService.ensureReady();
  const finalAgent = await retainedApprovedSigner(root);
  await root.vaultService.clearAll(password);
  await expect(sign(finalAgent)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  expect(root.vaultService.isSignedUp).toBe(false);
  expect(root.vaultService.isLocked).toBe(true);
  expect(await send(new IsCardanoReadyMsg())).toBe(false);
});
test("real automatic timer and configured device lock revoke retained SDK signer", async () => {
  const { root, send, deviceLock } = await unlocked();
  await root.cardanoService.ensureReady();
  const automatic = await retainedApprovedSigner(root);
  await send(new UpdateAutoLockAccountDurationMsg(10));
  await send(new StartAutoLockMonitoringMsg());
  for (let i = 0; i < 100 && !root.vaultService.isLocked; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(root.vaultService.isLocked).toBe(true);
  await expect(sign(automatic)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await send(new UnlockKeyRingMsg(password));
  await send(new UpdateAutoLockAccountDurationMsg(0));
  await send(new SetLockOnSleepMsg(true));
  await root.cardanoService.ensureReady();
  const device = await retainedApprovedSigner(root);
  deviceLock();
  expect(root.vaultService.isLocked).toBe(true);
  await expect(sign(device)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
});
test("failed identity command and failed password attempt never revive old grant", async () => {
  const { root, send, id } = await unlocked();
  await root.cardanoService.ensureReady();
  const old = await retainedApprovedSigner(root);
  await expect(send(new SelectKeyRingMsg("unknown-vault"))).rejects.toThrow();
  expect(root.keyRingService.selectedVaultId).toBe(id);
  await expect(sign(old)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await root.cardanoService.ensureReady();
  const next = await retainedApprovedSigner(root);
  await expect(
    root.vaultService.changeUserPassword("incorrect", "unused-new-password")
  ).rejects.toThrow();
  await expect(sign(next)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await root.vaultService.checkUserPassword(password);
});

test("failed actual vault persistence revokes grant and reconciles original selected identity", async () => {
  const { root, send, id, stores } = await unlocked();
  const b = await send(new NewMnemonicKeyMsg(words, hd, "public B"));
  await send(new SelectKeyRingMsg(id));
  await root.cardanoService.ensureReady();
  const old = await retainedApprovedSigner(root);
  const fault = jest
    .spyOn(stores.get("vault"), "set")
    .mockRejectedValueOnce(new Error("public cardano-root write fault"));
  try {
    await expect(send(new SelectKeyRingMsg(b.vaultId))).rejects.toThrow();
  } finally {
    fault.mockRestore();
  }
  expect(root.keyRingService.selectedVaultId).toBe(id);
  await expect(sign(old)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await root.cardanoService.ensureReady();
  expect(root.cardanoService.getOwner().vaultId).toBe(id);
});
test("independent actual roots do not receive another root configuration events", async () => {
  const first = await unlocked();
  const owner = first.root.cardanoService.getOwner();
  const second = await unlocked();
  await second.root.chainsService.setEndpoint("cardano-preview", {
    rpc: "https://root-two.invalid",
  });
  expect(first.root.cardanoService.getOwner()).toEqual(owner);
});

test("failed actual authority hydration cannot reach router readiness", async () => {
  const { ready, router } = await setup({ failAuthority: true });
  await expect(ready).rejects.toThrow();
  expect(router.isInitialized).toBe(false);
});

test("actual missing provider config rejects ensure and retains no runtime", async () => {
  const saved = process.env.BLOCKFROST_PROJECT_ID_PREVIEW;
  delete process.env.BLOCKFROST_PROJECT_ID_PREVIEW;
  try {
    const { root } = await unlocked();
    await expect(root.cardanoService.ensureReady()).rejects.toThrow(
      "provider_unavailable"
    );
    expect(root.cardanoService.isReady()).toBe(false);
    expect(root.cardanoService.getManager()).toBeUndefined();
  } finally {
    process.env.BLOCKFROST_PROJECT_ID_PREVIEW = saved;
  }
});

test("actual Cardano non-Cardano roundtrip revokes retained grant and rebuilds one runtime", async () => {
  const { root } = await unlocked();
  await root.cardanoService.ensureReady();
  const first = root.cardanoService.getManager();
  const agent = await retainedApprovedSigner(root);
  const before = root.cardanoService.getOwner();
  await root.chainsService.selectChainWithAck("cosmoshub-4");
  expect(root.cardanoService.getManager()).toBeUndefined();
  await expect(sign(agent)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  expect(() => root.cardanoService.ensureReady()).toThrow(
    "network_context_invalid_for_cardano"
  );
  await root.chainsService.selectChainWithAck("cardano-preview");
  await expect(sign(agent)).rejects.toThrow(
    /cardano_runtime_inactive|Cardano runtime inactive/
  );
  await root.cardanoService.ensureReady();
  const winner = root.cardanoService.getManager();
  expect(winner).not.toBe(first);
  expect(winner.hasWallet()).toBe(true);
  expect(root.cardanoService.getOwner().authorityRevision).toBeGreaterThan(
    before.authorityRevision
  );
  expect(
    root.cardanoService.disposeRuntimeIfInstance(first.getRuntimeInstanceId())
  ).toBe(false);
  expect(root.cardanoService.getManager()).toBe(winner);
});

test.each(["set", "clear", "endpoint"])(
  "actual %s route revokes retained real approved signer and disposes runtime",
  async (mutation) => {
    const {
      SetBlockfrostCredentialsMsg,
      ClearBlockfrostCredentialsMsg,
    } = require("@keplr-wallet/background");
    const { root, send } = await unlocked();
    if (mutation === "clear")
      await send(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "public-custom-project",
          true
        )
      );
    await root.cardanoService.ensureReady();
    const manager = root.cardanoService.getManager(),
      retained = await retainedApprovedSigner(root);
    expect(retained.activeSignature).toHaveLength(128);
    const before = root.cardanoService.getOwner(),
      calls = http.calls.length;
    if (mutation === "set")
      await send(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "public-next-project",
          true
        )
      );
    if (mutation === "clear")
      await send(
        new ClearBlockfrostCredentialsMsg("cardano-preview", "preview")
      );
    if (mutation === "endpoint")
      await root.chainsService.setEndpoint("cardano-preview", {
        rest: "https://new-provider.invalid/api/v0",
      });
    expect(root.cardanoService.getOwner().configGeneration).toBeGreaterThan(
      before.configGeneration
    );
    expect(root.cardanoService.getManager()).toBeUndefined();
    expect(manager.isDisposed()).toBe(true);
    await expect(sign(retained)).rejects.toThrow(
      /cardano_runtime_inactive|Cardano runtime inactive/
    );
    await turn();
    expect(http.posts).toEqual([]);
    expect(
      http.calls.slice(calls).every((call) => call.method !== "POST")
    ).toBe(true);
    const current = root.cardanoService.credentialsRuntime;
    const config = current.resolve(current.captureVersion("cardano-preview"));
    expect(config.projectId).toBe(
      mutation === "set" ? "public-next-project" : "public-synthetic-project"
    );
    if (mutation === "endpoint")
      expect(config.baseUrl).toBe("https://new-provider.invalid/api/v0");
    const create = jest.spyOn(CardanoWalletManager, "create");
    try {
      await root.cardanoService.ensureReady();
      expect(create).toHaveBeenLastCalledWith(
        expect.objectContaining({ blockfrostConfig: config })
      );
      expect(root.cardanoService.getManager()).not.toBe(manager);
    } finally {
      create.mockRestore();
    }
  }
);
