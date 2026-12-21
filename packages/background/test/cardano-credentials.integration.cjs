const {
  unlocked,
  setup,
  installHttp,
  password,
} = require("./cardano-transaction-fixture.cjs");
const {
  GetBlockfrostCredentialsMsg: Get,
  SetBlockfrostCredentialsMsg: Set,
  ClearBlockfrostCredentialsMsg: Clear,
  NewMnemonicKeyMsg,
  DeleteKeyRingMsg,
  LockKeyRingMsg,
  UnlockKeyRingMsg,
  getCardanoHandler,
} = require("@keplr-wallet/background");
let http;
beforeEach(() => {
  http = installHttp();
});
afterEach(async () => {
  await http.cleanup();
});
test("actual production routes installation/network isolation, export exclusion, one-wallet and last delete", async () => {
  const f = await unlocked();
  await f.send(
    new Set("cardano-preview", "preview", true, "public-preview-key", true)
  );
  await f.send(
    new Set("cardano-preprod", "preprod", false, "public-preprod-key", true)
  );
  expect(await f.send(new Get("cardano-preview", "preview"))).toMatchObject({
    projectId: "public-preview-key",
    useCustomKey: true,
  });
  const b = await f.send(
    new NewMnemonicKeyMsg(
      "abandon ".repeat(23) + "art",
      { account: 1, change: 0, addressIndex: 0 },
      "public B"
    )
  );
  expect(await f.send(new Get("cardano-preview", "preview"))).toMatchObject({
    projectId: "public-preview-key",
  });
  const exported = await f.root.keyRingService.exportKeyRingVaults(password);
  expect(exported).toHaveLength(2);
  expect(JSON.stringify(exported)).not.toContain("public-preview-key");
  await f.send(new DeleteKeyRingMsg(f.id, password));
  expect(await f.send(new Get("cardano-preprod", "preprod"))).toMatchObject({
    projectId: "public-preprod-key",
    useCustomKey: false,
  });
  await f.send(new DeleteKeyRingMsg(b.vaultId, password));
  expect(f.root.vaultService.getVaults("cardanoBlockfrostCredentials")).toEqual(
    []
  );
});
test("real Vault password change/restart keeps credentials, locked internal metadata and external denial", async () => {
  const f = await unlocked();
  await f.send(
    new Set("cardano-preview", "preview", true, "public-persist-key", true)
  );
  await f.root.vaultService.changeUserPassword(
    password,
    "public-credentials-password"
  );
  await f.send(new LockKeyRingMsg());
  expect(await f.send(new Get("cardano-preview", "preview"))).toEqual({
    locked: true,
    hasCustomKey: true,
    network: "preview",
    chainId: "cardano-preview",
  });
  expect(() =>
    getCardanoHandler(f.root.cardanoService)(
      { isInternalMsg: false },
      new Get("cardano-preview", "preview")
    )
  ).toThrow("internal");
  f.root.dispose();
  f.root.phishingListService.stop();
  f.router.unlisten();
  const next = await setup({ sharedStores: f.stores });
  await next.ready;
  await next.send(new UnlockKeyRingMsg("public-credentials-password"));
  expect(await next.send(new Get("cardano-preview", "preview"))).toMatchObject({
    projectId: "public-persist-key",
    useCustomKey: true,
  });
  await next.send(new Clear("cardano-preview", "preview"));
  expect(await next.send(new Get("cardano-preview", "preview"))).toMatchObject({
    hasCustomKey: false,
    useCustomKey: false,
  });
  await expect(
    next.send(new Set("cardano-preview", "preprod", true, "public-key", true))
  ).rejects.toThrow();
});

test("actual persistence ack faults retain old config or fail closed on unknown pointer readback", async () => {
  const f = await unlocked();
  await f.send(
    new Set("cardano-preview", "preview", true, "old-public-key", true)
  );
  const store = f.stores.get("vault"),
    originalGet = store.get.bind(store),
    originalSet = store.set.bind(store);
  const before = f.root.cardanoService.credentialsRuntime.generation;
  const failCandidate = jest
    .spyOn(store, "set")
    .mockImplementation((key, value) => {
      if (key.startsWith("persistence/v1/candidate/"))
        throw new Error("public candidate fault");
      return originalSet(key, value);
    });
  try {
    await expect(
      f.send(
        new Set("cardano-preview", "preview", true, "next-public-key", true)
      )
    ).rejects.toThrow("save_failed");
    expect(f.root.cardanoService.credentialsRuntime.generation).toBe(before);
    expect(await f.send(new Get("cardano-preview", "preview"))).toMatchObject({
      projectId: "old-public-key",
    });
  } finally {
    failCandidate.mockRestore();
  }
  let pointerWritten = false;
  const write = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      await originalSet(key, value);
      if (key === "persistence/v1/active") pointerWritten = true;
    });
  const read = jest.spyOn(store, "get").mockImplementation((key) => {
    if (pointerWritten && key === "persistence/v1/active")
      throw new Error("public readback fault");
    return originalGet(key);
  });
  try {
    await expect(
      f.send(
        new Set("cardano-preview", "preview", true, "unknown-public-key", true)
      )
    ).rejects.toThrow("save_failed");
    expect(f.root.cardanoService.credentialsRuntime.generation).toBeGreaterThan(
      before
    );
    expect(() =>
      f.root.cardanoService.credentialsRuntime.captureVersion("cardano-preview")
    ).toThrow("recovery_required");
  } finally {
    read.mockRestore();
    write.mockRestore();
  }
});

test("actual pending validation cannot overtake a newer clear or network context change", async () => {
  const f = await unlocked(),
    held = http.pauseAt("network");
  const pending = f.send(
    new Set(
      "cardano-preview",
      "preview",
      true,
      "old-validation-public-key",
      true
    )
  );
  const refused = expect(pending).rejects.toThrow("revoked");
  await held.entered;
  await f.send(new Clear("cardano-preview", "preview"));
  held.release();
  await refused;
  expect(await f.send(new Get("cardano-preview", "preview"))).toMatchObject({
    hasCustomKey: false,
  });
});

test("endpoint change during Vault candidate acknowledgement fails closed after commit", async () => {
  const f = await unlocked(),
    store = f.stores.get("vault"),
    original = store.set.bind(store);
  let enter, release;
  const entered = new Promise((r) => {
      enter = r;
    }),
    held = new Promise((r) => {
      release = r;
    });
  const write = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      await original(key, value);
      if (key.startsWith("persistence/v1/candidate/")) {
        enter();
        await held;
      }
    });
  try {
    const saving = f.send(
        new Set(
          "cardano-preview",
          "preview",
          true,
          "candidate-public-key",
          true
        )
      ),
      refused = expect(saving).rejects.toThrow("save_failed");
    await entered;
    await f.root.chainsService.setEndpoint("cardano-preview", {
      rest: "https://changed-during-ack.invalid/api/v0",
    });
    release();
    await refused;
    expect(() =>
      f.root.cardanoService.credentialsRuntime.captureVersion("cardano-preview")
    ).toThrow("recovery_required");
  } finally {
    release();
    write.mockRestore();
  }
});

test.each([401, 403, 402, 429, "timeout"])(
  "actual SDK transport %s is sanitized with quota/burst distinction",
  async (fault) => {
    const {
      createBlockfrostProviders,
    } = require("@keplr-wallet/cardano/build/wallet/lib/providers");
    const {
      wasRateLimitedRecently,
      getBlockfrostProviderFailure,
      resetBlockfrostRateLimitTelemetry,
    } = require("@keplr-wallet/cardano");
    const { GetCardanoProviderStatusMsg } = require("@keplr-wallet/background");
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    resetBlockfrostRateLimitTelemetry("Preview");
    const original = http.fetchSpy.getMockImplementation(),
      logs = [],
      secret = "public-reflective-project-id";
    const logger = Object.fromEntries(
      ["trace", "debug", "info", "warn", "error", "fatal"].map((level) => [
        level,
        (...args) => logs.push(args),
      ])
    );
    const providers = createBlockfrostProviders({
      blockfrostConfig: {
        baseUrl: "https://provider.invalid/api/v0",
        projectId: secret,
        rateLimiter: { schedule: (task) => task() },
      },
      logger,
      chainName: "Preview",
      runtimeInstanceId: `credentials-http-${fault}`,
      chainId: "cardano-preview",
    });
    http.fetchSpy.mockImplementation(async () => {
      if (fault === "timeout") throw new Error(`headers project_id ${secret}`);
      return new Response(
        JSON.stringify({
          message: `reflected ${secret}`,
          request: {
            headers: { project_id: secret },
            url: `https://provider.invalid?key=${secret}`,
          },
        }),
        { status: fault }
      );
    });
    try {
      let failure;
      try {
        await providers.networkInfoProvider.genesisParameters();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(String(failure)).not.toContain(secret);
      expect(JSON.stringify(failure)).not.toContain(secret);
      expect(JSON.stringify(logs)).not.toContain(secret);
      expect(wasRateLimitedRecently("Preview")).toBe(fault === 402);
      expect(getBlockfrostProviderFailure("Preview")).toBe(
        fault === 401 || fault === 403
          ? "invalid_key"
          : fault === 402
          ? "quota_exceeded"
          : fault === 429
          ? "burst_throttle"
          : "unavailable"
      );
      const status = await f.send(
        new GetCardanoProviderStatusMsg("cardano-preview")
      );
      expect(status.state).toBe(
        fault === 402 ? "blockfrost_rate_limited" : "provider_unavailable"
      );
      expect(status.blockfrostLimit.showBuiltinLimitCta).toBe(fault === 402);
      expect(JSON.stringify(status)).not.toContain(secret);
    } finally {
      http.fetchSpy.mockImplementation(original);
      providers.dispose();
      resetBlockfrostRateLimitTelemetry("Preview");
    }
  }
);

// A coordinator readiness failure must not enter the SDK builder.
test.each([402, 429, "unavailable"])(
  "actual %s readiness failure preserves safe classification and never calls SDK build",
  async (fault) => {
    const {
      createBlockfrostProviders,
    } = require("@keplr-wallet/cardano/build/wallet/lib/providers");
    const {
      resetBlockfrostRateLimitTelemetry,
    } = require("@keplr-wallet/cardano");
    const { BuildSendAdaTxDraftMsg } = require("@keplr-wallet/background");
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    const manager = f.root.cardanoService.getManager();
    const build = jest.spyOn(manager, "buildSendAdaTxDraftOutcome");
    const original = http.fetchSpy.getMockImplementation();
    resetBlockfrostRateLimitTelemetry("Preview");
    const providers = createBlockfrostProviders({
      blockfrostConfig: {
        baseUrl: "https://provider.invalid/api/v0",
        projectId: "public-quota-key",
        rateLimiter: { schedule: (task) => task() },
      },
      logger: console,
      chainName: "Preview",
      runtimeInstanceId: `credentials-quota-${fault}`,
      chainId: "cardano-preview",
    });
    let ready;
    try {
      http.fetchSpy.mockImplementation(async () => {
        if (fault === "unavailable") throw new Error("public unavailable");
        return new Response(
          JSON.stringify({ message: "public synthetic provider error" }),
          { status: fault }
        );
      });
      await expect(
        providers.networkInfoProvider.genesisParameters()
      ).rejects.toThrow();
      http.fetchSpy.mockImplementation(original);
      ready = jest
        .spyOn(f.root.cardanoService, "ensureReady")
        .mockRejectedValue(new Error("Timeout has occurred"));
      await expect(
        f.send(
          new BuildSendAdaTxDraftMsg(
            "public-address",
            "1000000",
            undefined,
            "cardano-preview"
          )
        )
      ).rejects.toThrow(
        fault === 402
          ? "cardano_ui_error:blockfrost_builtin_limit:"
          : "Timeout has occurred"
      );
      expect(build).not.toHaveBeenCalled();
    } finally {
      ready?.mockRestore();
      build.mockRestore();
      providers.dispose();
      http.fetchSpy.mockImplementation(original);
      resetBlockfrostRateLimitTelemetry("Preview");
    }
  }
);

test.each([
  ["current402", { status: 402 }, "blockfrost_rate_limited"],
  ["quota-message", new Error("quota exceeded"), "blockfrost_rate_limited"],
  ["burst429", { status: 429 }, "provider_unavailable"],
  ["generic", new Error("public readiness failure"), "provider_unavailable"],
])(
  "current %s readiness error is classified without requiring prior telemetry",
  async (_label, failure, state) => {
    const {
      resetBlockfrostRateLimitTelemetry,
    } = require("@keplr-wallet/cardano");
    const { GetCardanoProviderStatusMsg } = require("@keplr-wallet/background");
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    resetBlockfrostRateLimitTelemetry("Preview");
    const ready = jest
      .spyOn(f.root.cardanoService, "ensureReady")
      .mockRejectedValue(failure);
    try {
      const status = await f.send(
        new GetCardanoProviderStatusMsg("cardano-preview")
      );
      expect(status.state).toBe(state);
      expect(status.blockfrostLimit.showBuiltinLimitCta).toBe(
        state === "blockfrost_rate_limited"
      );
      expect(status.blockfrostLimit.showUserKeyLimitWarning).toBe(false);
      expect(status).not.toHaveProperty("items");
      expect(status).not.toHaveProperty("isSettled");
    } finally {
      ready.mockRestore();
      resetBlockfrostRateLimitTelemetry("Preview");
    }
  }
);
