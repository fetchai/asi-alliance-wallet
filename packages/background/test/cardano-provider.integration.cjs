const {
  unlocked,
  setup,
  installHttp,
  password,
} = require("./cardano-transaction-fixture.cjs");
const background = require("@keplr-wallet/background");
const { JSONUint8Array } = require("@keplr-wallet/router");
const {
  InExtensionMessageRequester,
} = require("@keplr-wallet/router-extension");
const { Keplr, ExtensionCoreFetchWallet } = require("@keplr-wallet/provider");
const {
  ListCosmosAccountsMsg: ProviderListMsg,
} = require("@keplr-wallet/provider/build/types/msgs");
const {
  NewMnemonicKeyMsg,
  SelectKeyRingMsg,
  LockKeyRingMsg,
  DeleteKeyRingMsg,
  GetKeyRingStatusMsg,
  GetCosmosKeyMsg,
  GetCosmosKeysSettledMsg,
  GetCosmosKeysForEachVaultSettledMsg,
  ListCosmosAccountsMsg,
} = background;
const words = "abandon ".repeat(23) + "art";
const hd = { account: 1, change: 0, addressIndex: 0 };
let http;
beforeEach(() => {
  http = installHttp();
});
afterEach(async () => {
  await http.cleanup();
  jest.restoreAllMocks();
});
function wire(f, { external = true, approve = true } = {}) {
  let outside = external;
  const prompts = [],
    registrations = [];
  browser.tabs.create = async (data) => {
    registrations.push(data);
  };
  browser.windows.getCurrent = async () => ({ id: 1 });
  const interaction = f.root.keyRingService.interactionService;
  f.router.envProducer = (sender) => ({
    sender,
    isInternalMsg: !outside,
    requestInteraction: async (_uri, msg) => {
      prompts.push(msg.data);
      if (typeof approve === "function") approve(msg.data, interaction);
      else if (approve) interaction.approve(msg.data.id, undefined);
      else interaction.reject(msg.data.id);
    },
  });
  const requester = new InExtensionMessageRequester();
  return {
    requester,
    prompts,
    registrations,
    external(value) {
      outside = value;
      location.origin = value
        ? "https://dapp.invalid"
        : "https://extension.invalid";
      location.href = `${location.origin}/test.html`;
    },
    send(msg) {
      this.external(outside);
      return requester.sendMessage("background", msg);
    },
  };
}
test("actual root external list permission and stable Cardano identities; provider serialization", async () => {
  const f = await unlocked();
  const b = await f.send(new NewMnemonicKeyMsg(words, hd, "public B"));
  await f.send(new SelectKeyRingMsg(f.id));
  const w = wire(f);
  const rows = await w.send(new ProviderListMsg("cardano-preview"));
  expect(w.prompts).toHaveLength(1);
  expect(w.prompts[0].data.origins).toEqual(["https://dapp.invalid"]);
  expect(w.prompts[0].data.chainIds).toEqual(["cardano-preview"]);
  expect(rows.map((r) => r.vaultId)).toEqual([f.id, b.vaultId]);
  expect(rows.every((r) => r.status === "fulfilled")).toBe(true);
  expect(rows[0].value).toMatchObject({
    vaultId: f.id,
    algo: "cardano_address_only",
    pubKey: new Uint8Array(),
    ethereumHexAddress: "",
  });
  expect(rows[0].value.bech32Address).not.toBe(rows[1].value.bech32Address);
  const keplr = new Keplr("public", "extension", w.requester);
  const fetch = new ExtensionCoreFetchWallet(keplr, "public", w.requester);
  const accounts = await fetch.wallet.accounts.listAccounts();
  expect(accounts.map((a) => a.vaultId)).toEqual([f.id, b.vaultId]);
  expect(w.prompts).toHaveLength(1);
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  const key = await keplr.getKey("cardano-preview");
  expect(key.bech32Address).toBe(rows[0].value.bech32Address);
  const settled = await keplr.getKeysSettled([
    "cardano-preview",
    "cosmoshub-4",
  ]);
  expect(settled.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(settled[1].value.algo).toBe("secp256k1");
  expect(settled[1].value.pubKey.length).toBe(33);
});
test("actual origin/internal guards reject status, arbitrary IDs and forged origins", async () => {
  const f = await unlocked();
  const w = wire(f);
  await expect(w.send(new GetKeyRingStatusMsg())).rejects.toThrow(
    "Permission rejected"
  );
  await expect(
    w.send(new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id]))
  ).rejects.toThrow("Permission rejected");
  const msg = new ListCosmosAccountsMsg("cardano-preview");
  msg.origin = "https://other.invalid";
  const raw = await f.router.onMessageHandler(
    { port: "background", type: msg.type(), msg: JSONUint8Array.wrap(msg) },
    { url: "https://dapp.invalid/test", id: browser.runtime.id }
  );
  expect(raw.error).toBe("Invalid origin");
  expect(w.prompts).toEqual([]);
});
test("denied external list never derives or enumerates public addresses", async () => {
  const f = await unlocked();
  const w = wire(f, { approve: false });
  const derive = jest.spyOn(f.root.keyRingService.cardano, "getKey");
  await expect(
    w.send(new ListCosmosAccountsMsg("cardano-preview"))
  ).rejects.toThrow("Request rejected");
  expect(w.prompts).toHaveLength(1);
  expect(derive).not.toHaveBeenCalled();
});
test("actual empty external registration differs from internal empty no-interaction", async () => {
  const f = await setup();
  await f.ready;
  const w = wire(f);
  await expect(
    w.send(new ListCosmosAccountsMsg("cardano-preview"))
  ).rejects.toThrow("create their accounts first");
  expect(w.registrations).toEqual([{ url: "/popup.html#/register" }]);
  expect(w.prompts).toEqual([]);
  w.external(false);
  expect(
    await w.send(new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", []))
  ).toEqual([]);
  expect(w.prompts).toEqual([]);
  expect(w.registrations).toHaveLength(1);
});
test("internal locked/wrong vault/unknown exact chain retain settled identity and safe errors", async () => {
  const f = await unlocked();
  const w = wire(f, { external: false });
  const mixed = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [
      f.id,
      "not-a-vault",
    ])
  );
  expect(mixed.map((r) => [r.vaultId, r.status])).toEqual([
    [f.id, "fulfilled"],
    ["not-a-vault", "rejected"],
  ]);
  const unknown = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview-extra", [f.id])
  );
  expect(unknown[0]).toMatchObject({
    status: "rejected",
    vaultId: f.id,
    reason: { message: "Public key unavailable" },
  });
  await w.send(new LockKeyRingMsg());
  const locked = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id])
  );
  expect(locked[0].status).toBe("rejected");
  expect(locked[0].vaultId).toBe(f.id);
  expect(w.prompts).toEqual([]);
});
test("previously settled successful row is revoked by lock while another real SDK read waits", async () => {
  const f = await unlocked();
  const b = await f.send(new NewMnemonicKeyMsg(words, hd, "public B"));
  const w = wire(f, { external: false });
  const adapter = f.root.keyRingService.cardano;
  const original = adapter.getKey.bind(adapter);
  let release, entered;
  const blocked = new Promise((r) => {
    release = r;
  });
  const started = new Promise((r) => {
    entered = r;
  });
  const spy = jest
    .spyOn(adapter, "getKey")
    .mockImplementation((chainId, id) => {
      const flight = original(chainId, id);
      if (id !== b.vaultId) return flight;
      return {
        completion: flight.completion,
        result: flight.then(async (key) => {
          entered();
          await blocked;
          return key;
        }),
        then(resolve, reject) {
          return this.result.then(resolve, reject);
        },
      };
    });
  const list = w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [
      f.id,
      b.vaultId,
    ])
  );
  await started;
  await w.send(new LockKeyRingMsg());
  release();
  const rows = await list;
  expect(rows.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(rows.map((r) => r.vaultId)).toEqual([f.id, b.vaultId]);
  spy.mockRestore();
});
test("real getKey/getKeysSettled preserve foreign origin permission prompts and registered family guard", async () => {
  const f = await unlocked();
  const w = wire(f, { approve: false });
  await expect(w.send(new GetCosmosKeyMsg("cardano-preview"))).rejects.toThrow(
    "Request rejected"
  );
  await expect(
    w.send(new GetCosmosKeysSettledMsg(["cosmoshub-4"]))
  ).rejects.toThrow("Request rejected");
  expect(w.prompts).toHaveLength(2);
  await expect(
    w.send(new ListCosmosAccountsMsg("cardano-unregistered"))
  ).rejects.toThrow();
});
test("internal late deletion revalidates an already successful row at list publication", async () => {
  const f = await unlocked();
  const b = await f.send(new NewMnemonicKeyMsg(words, hd, "public B"));
  const w = wire(f, { external: false });
  const adapter = f.root.keyRingService.cardano,
    original = adapter.getKey.bind(adapter);
  let release, entered;
  const blocked = new Promise((r) => {
    release = r;
  });
  const started = new Promise((r) => {
    entered = r;
  });
  jest.spyOn(adapter, "getKey").mockImplementation((chainId, id) => {
    const flight = original(chainId, id);
    return id !== b.vaultId
      ? flight
      : {
          completion: flight.completion,
          then(resolve, reject) {
            return flight
              .then(async (key) => {
                entered();
                await blocked;
                return key;
              })
              .then(resolve, reject);
          },
        };
  });
  const list = w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [
      f.id,
      b.vaultId,
    ])
  );
  await started;
  await w.send(new DeleteKeyRingMsg(f.id, password));
  release();
  const rows = await list;
  expect(rows[0]).toMatchObject({ status: "rejected", vaultId: f.id });
  expect(rows[1]).toMatchObject({ status: "fulfilled", vaultId: b.vaultId });
});
test("actual router keeps current signing, readiness and credential routes internal", async () => {
  const f = await unlocked();
  const w = wire(f);
  w.external(true);
  for (const name of [
    "IsCardanoReadyMsg",
    "BuildSendAdaTxDraftMsg",
    "RequestSendAdaTxDraftApprovalMsg",
    "DiscardSendAdaTxDraftMsg",
    "ConfirmSendAdaTxDraftMsg",
    "GetBlockfrostCredentialsMsg",
    "SetBlockfrostCredentialsMsg",
    "ClearBlockfrostCredentialsMsg",
    "GetCardanoProviderStatusMsg",
  ]) {
    const ctor = background[name];
    const raw = await f.router.onMessageHandler(
      {
        port: "background",
        type: ctor.type(),
        msg: { origin: location.origin },
      },
      { url: location.href, id: browser.runtime.id }
    );
    expect(raw.error).toBe("Permission rejected");
  }
  expect(w.prompts).toEqual([]);
});
test("requester rejects null transport envelope before account consumer access", async () => {
  const f = await unlocked();
  const w = wire(f);
  jest.spyOn(browser.runtime, "sendMessage").mockResolvedValueOnce(null);
  await expect(w.send(new ProviderListMsg("cardano-preview"))).rejects.toThrow(
    "Null result"
  );
});
test("actual guarded reads persist public projection and retain stale address on transient failure", async () => {
  const f = await unlocked();
  const w = wire(f, { external: false });
  const first = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id])
  );
  const adapter = f.root.keyRingService.cardano;
  const spy = jest.spyOn(adapter, "getKey").mockImplementation(() => {
    throw Error("synthetic transient SDK unavailable");
  });
  const failed = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id])
  );
  expect(failed[0]).toMatchObject({
    vaultId: f.id,
    status: "rejected",
    cached: { bech32Address: first[0].value.bech32Address },
  });
  const cache = f.root.keyRingService.publicAddressCache;
  await cache.flush();
  const data = await cache.storage.get("public-address-projection:v1");
  expect(data[0]).toMatchObject({
    vaultId: f.id,
    chainId: "cardano-preview",
    account: 0,
    state: "stale",
    error: "unavailable",
  });
  expect(JSON.stringify(data)).not.toMatch(
    /sensitive|cipher|password|mnemonicWords|sessionEpoch|guard/
  );
  spy.mockRestore();
  await w.send(new LockKeyRingMsg());
  const locked = await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id])
  );
  expect(locked[0].cached).toBeUndefined();
  await cache.flush();
});
test("delayed public cache storage does not block actual root offline SDK key read", async () => {
  const {
    PublicAddressCache,
  } = require("@keplr-wallet/background/build/keyring/public-address-cache");
  const f = await unlocked();
  const w = wire(f, { external: false });
  let release;
  const storage = {
    get: () =>
      new Promise((r) => {
        release = r;
      }),
    set: async () => {},
  };
  f.root.keyRingService.publicAddressCache = new PublicAddressCache(storage);
  const read = w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [f.id])
  );
  let timer;
  const result = await Promise.race([
    read,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("blocked by storage")), 2000);
    }),
  ]);
  clearTimeout(timer);
  expect(result[0].status).toBe("fulfilled");
  release([]);
  await f.root.keyRingService.publicAddressCache.flush();
});
test("actual KeyRingStore selection rename and nonselected delete publish authoritative ACK data", async () => {
  const { KeyRingStore } = require("@keplr-wallet/stores-core");
  const f = await unlocked();
  const b = await f.send(new NewMnemonicKeyMsg(words, hd, "public B"));
  const w = wire(f, { external: false });
  w.external(false);
  const events = { dispatchEvent: jest.fn() };
  const store = new KeyRingStore(events, w.requester);
  await store.waitUntilInitialized();
  await store.selectKeyRing(f.id);
  expect(store.selectedKeyInfo.id).toBe(f.id);
  await store.changeKeyRingName(b.vaultId, "Renamed B");
  expect(store.keyInfos.find((i) => i.id === b.vaultId).name).toBe("Renamed B");
  await w.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [
      f.id,
      b.vaultId,
    ])
  );
  const cache = f.root.keyRingService.publicAddressCache;
  const retainedIdentity = f.root.keyRingService.publicAddressIdentity(
    f.id,
    "cardano-preview"
  );
  const removedIdentity = f.root.keyRingService.publicAddressIdentity(
    b.vaultId,
    "cardano-preview"
  );
  await cache.flush();
  expect(cache.get(retainedIdentity)).toBeDefined();
  expect(cache.get(removedIdentity)).toBeDefined();
  await store.deleteKeyRing(b.vaultId, password);
  expect(cache.get(retainedIdentity)).toBeDefined();
  expect(cache.get(removedIdentity)).toBeUndefined();
  await cache.flush();
  expect(store.keyInfos.map((i) => i.id)).toEqual([f.id]);
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  expect(events.dispatchEvent).toHaveBeenCalledTimes(3);
});

function switchDeferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function switchFixture() {
  const f = await unlocked();
  const target = await f.send(new NewMnemonicKeyMsg(words, hd, "switch B"));
  await f.send(new SelectKeyRingMsg(f.id));
  const rows = await f.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [target.vaultId])
  );
  const address = rows[0].value.bech32Address;
  const prompted = switchDeferred();
  let onSwitchPrompt = (data) => prompted.resolve(data);
  const w = wire(f, {
    approve: (data, interaction) => {
      if (data.type === background.SwitchAccountMsg.type())
        onSwitchPrompt(data);
      else interaction.approve(data.id, undefined);
    },
  });
  await w.send(new ListCosmosAccountsMsg("cardano-preview"));
  const start = (requested = address) => {
    w.external(true);
    let settled = false;
    const result = w.send(new background.SwitchAccountMsg(requested)).then(
      () => {
        settled = true;
        return { ok: true };
      },
      (error) => {
        settled = true;
        return { ok: false, error };
      }
    );
    return { result, settled: () => settled };
  };
  const decide = (request, approve = true) => {
    w.external(false);
    return w.send(
      new background.DecideAccountSwitchMsg(
        request.id,
        request.data.operationId,
        approve
      )
    );
  };
  return {
    f,
    target,
    address,
    w,
    prompted,
    start,
    decide,
    setPromptListener: (listener) => {
      onSwitchPrompt = listener;
    },
  };
}

test("real external operation waits through ACTIVE persistence and domain ACK; generic approval alone cannot succeed", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  const vault = s.f.stores.get("vault");
  const entered = switchDeferred(),
    release = switchDeferred();
  const set = vault.set.bind(vault);
  jest.spyOn(vault, "set").mockImplementation(async (key, value) => {
    if (key === "persistence/v1/active") {
      entered.resolve();
      await release.promise;
    }
    return set(key, value);
  });
  const decision = s.decide(request);
  await entered.promise;
  s.f.root.keyRingService.interactionService.approve(
    request.id,
    "generic premature"
  );
  await Promise.resolve();
  expect(operation.settled()).toBe(false);
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
  release.resolve();
  const ack = await decision;
  expect(ack).toMatchObject({
    operationId: request.data.operationId,
    interactionId: request.id,
    targetVaultId: s.target.vaultId,
    outcome: "committed",
  });
  expect(await operation.result).toEqual({ ok: true });
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.target.vaultId);
});

test("generic approval, wrong IDs, duplicate decision and rejection never approve another interaction", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  s.w.external(false);
  await expect(
    s.w.send(new background.DecideAccountSwitchMsg(request.id, "wrong", true))
  ).rejects.toThrow();
  expect(operation.settled()).toBe(false);
  await s.decide(request, false);
  expect((await operation.result).ok).toBe(false);
  await expect(s.decide(request)).rejects.toThrow();
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test("network ABA revokes old request; stale foreground query/decision disabled", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  await s.f.root.chainsService.selectChainWithAck("cardano-preprod");
  await s.f.root.chainsService.selectChainWithAck("cardano-preview");
  expect((await operation.result).ok).toBe(false);
  s.w.external(false);
  await expect(
    s.w.send(
      new background.GetAccountSwitchStateMsg(
        request.id,
        request.data.operationId
      )
    )
  ).resolves.toEqual({ active: false });
  await expect(s.decide(request)).rejects.toThrow();
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test.each(["manual", "lock", "delete"])(
  "%s owner/session change revokes pending operation",
  async (change) => {
    const s = await switchFixture();
    const operation = s.start();
    const request = await s.prompted.promise;
    s.w.external(false);
    if (change === "manual") {
      await s.w.send(new SelectKeyRingMsg(s.target.vaultId));
      await s.w.send(new SelectKeyRingMsg(s.f.id));
    }
    if (change === "lock") {
      await s.w.send(new LockKeyRingMsg());
      await s.w.send(new background.UnlockKeyRingMsg(password));
    }
    if (change === "delete")
      await s.w.send(new DeleteKeyRingMsg(s.target.vaultId, password));
    expect((await operation.result).ok).toBe(false);
    await expect(s.decide(request)).rejects.toThrow();
    expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
  }
);

test("domain revoke during unresolved window lookup prevents late insertion and UI dispatch", async () => {
  const s = await switchFixture();
  const lookup = switchDeferred(),
    entered = switchDeferred();
  browser.windows.getCurrent = () => {
    entered.resolve();
    return lookup.promise;
  };
  const operation = s.start();
  await entered.promise;
  s.w.external(false);
  await s.w.send(new LockKeyRingMsg());
  expect((await operation.result).ok).toBe(false);
  lookup.resolve({ id: 1 });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  expect(
    s.f.root.keyRingService.interactionService.getInteractionWaitingDataArray()
  ).toEqual([]);
  expect(
    s.w.prompts.filter(
      (data) => data.type === background.SwitchAccountMsg.type()
    )
  ).toEqual([]);
});

test("target derivation null/rejection cannot become an approval", async () => {
  const s = await switchFixture();
  jest.spyOn(s.f.root.keyRingService.cardano, "getKey").mockResolvedValue(null);
  const operation = s.start();
  expect((await operation.result).ok).toBe(false);
  expect(
    s.f.root.keyRingService.interactionService.getInteractionWaitingDataArray()
  ).toEqual([]);
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test("registry mutation after request revokes exact address context", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  const resolver = s.f.root.chainsService.resolveRegisteredChainFamily.bind(
    s.f.root.chainsService
  );
  jest
    .spyOn(s.f.root.chainsService, "resolveRegisteredChainFamily")
    .mockImplementation((chainId) =>
      chainId === "cardano-preview" ? undefined : resolver(chainId)
    );
  await expect(s.decide(request)).rejects.toThrow();
  expect((await operation.result).ok).toBe(false);
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test("definite persistence failure rejects approval without identity publication", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  const vault = s.f.stores.get("vault"),
    set = vault.set.bind(vault);
  jest
    .spyOn(vault, "set")
    .mockImplementation((key, value) =>
      key.startsWith("persistence/v1/candidate/")
        ? Promise.reject(new Error("candidate write fault"))
        : set(key, value)
    );
  await expect(s.decide(request)).rejects.toThrow();
  expect((await operation.result).ok).toBe(false);
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test("post-commit notification failure yields committed reconciliation ACK, never rollback", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  s.f.root.keyRingService.addIdentityTransitionHandler((event) => {
    if (event.phase === "committed")
      throw new Error("postcommit notification fault");
  });
  await expect(s.decide(request)).resolves.toMatchObject({
    outcome: "committed-needs-refresh",
  });
  expect(await operation.result).toEqual({ ok: true });
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.target.vaultId);
});

test("registered fallback precedes unsupported wallet selection; definite failure compensates exact staged revision", async () => {
  const f = await unlocked();
  const unsupported = await f.send(
    new NewMnemonicKeyMsg("abandon ".repeat(11) + "about", hd, "12 words")
  );
  await f.send(new SelectKeyRingMsg(f.id));
  await f.root.chainsService.selectChainWithAck("cardano-preview");
  const before = (await f.root.chainsService.getNetworkProjection()).selection;
  const vault = f.stores.get("vault"),
    set = vault.set.bind(vault);
  const fault = jest
    .spyOn(vault, "set")
    .mockImplementation((key, value) =>
      key.startsWith("persistence/v1/candidate/")
        ? Promise.reject(new Error("candidate write fault"))
        : set(key, value)
    );
  await expect(
    f.send(new SelectKeyRingMsg(unsupported.vaultId))
  ).rejects.toThrow();
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  expect((await f.root.chainsService.getNetworkProjection()).selection).toEqual(
    { chainId: before.chainId, revision: before.revision + 2 }
  );
  fault.mockRestore();
  await f.send(new SelectKeyRingMsg(unsupported.vaultId));
  expect(f.root.keyRingService.selectedVaultId).toBe(unsupported.vaultId);
  expect(
    (await f.root.chainsService.getNetworkProjection()).selection.chainId
  ).toBe("cosmoshub-4");
});

test("generic approval before domain decision never commits or resolves successfully", async () => {
  const s = await switchFixture();
  const operation = s.start();
  const request = await s.prompted.promise;
  s.f.root.keyRingService.interactionService.approve(request.id, s.address);
  expect((await operation.result).ok).toBe(false);
  await expect(s.decide(request)).rejects.toThrow();
  expect(s.f.root.keyRingService.selectedVaultId).toBe(s.f.id);
});

test.each(["later", "ABA"])(
  "%s network selection prevents compensation from overwriting later authority",
  async (kind) => {
    const f = await unlocked();
    const unsupported = await f.send(
      new NewMnemonicKeyMsg("abandon ".repeat(11) + "about", hd, "12 words")
    );
    await f.send(new SelectKeyRingMsg(f.id));
    await f.root.chainsService.selectChainWithAck("cardano-preview");
    const before = (await f.root.chainsService.getNetworkProjection())
      .selection;
    const vault = f.stores.get("vault"),
      set = vault.set.bind(vault);
    const manual = [];
    jest.spyOn(vault, "set").mockImplementation((key, value) => {
      if (key.startsWith("persistence/v1/candidate/")) {
        manual.push(f.root.chainsService.selectChainWithAck("cardano-preprod"));
        if (kind === "ABA")
          manual.push(f.root.chainsService.selectChainWithAck("cosmoshub-4"));
        return Promise.reject(new Error("definite candidate failure"));
      }
      return set(key, value);
    });
    await expect(
      f.send(new SelectKeyRingMsg(unsupported.vaultId))
    ).rejects.toThrow();
    await Promise.all(manual);
    expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
    expect(
      (await f.root.chainsService.getNetworkProjection()).selection
    ).toEqual({
      chainId: kind === "ABA" ? "cosmoshub-4" : "cardano-preprod",
      revision: before.revision + (kind === "ABA" ? 3 : 2),
    });
  }
);

test("ambiguous ACTIVE readback never permits fallback compensation or a false committed ACK", async () => {
  const f = await unlocked();
  const unsupported = await f.send(
    new NewMnemonicKeyMsg("abandon ".repeat(11) + "about", hd, "12 words")
  );
  await f.send(new SelectKeyRingMsg(f.id));
  await f.root.chainsService.selectChainWithAck("cardano-preview");
  const vault = f.stores.get("vault"),
    set = vault.set.bind(vault),
    get = vault.get.bind(vault);
  let written = false;
  jest.spyOn(vault, "set").mockImplementation(async (key, value) => {
    await set(key, value);
    if (key === "persistence/v1/active") written = true;
  });
  jest
    .spyOn(vault, "get")
    .mockImplementation((key) =>
      written && key === "persistence/v1/active"
        ? Promise.reject(new Error("ambiguous active readback"))
        : get(key)
    );
  await expect(
    f.send(new SelectKeyRingMsg(unsupported.vaultId))
  ).rejects.toThrow();
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  expect(
    (await f.root.chainsService.getNetworkProjection()).selection.chainId
  ).toBe("cosmoshub-4");
});

test("repair validates exact selected vault and network revision", async () => {
  const f = await unlocked();
  const unsupported = await f.send(
    new NewMnemonicKeyMsg("abandon ".repeat(11) + "about", hd, "12 words")
  );
  const context = (await f.root.chainsService.getNetworkProjection()).selection;
  await expect(
    f.send(
      new background.EnsureCompatibleAccountNetworkMsg(
        f.id,
        context.chainId,
        context.revision
      )
    )
  ).rejects.toThrow();
  await f.send(
    new background.EnsureCompatibleAccountNetworkMsg(
      unsupported.vaultId,
      context.chainId,
      context.revision
    )
  );
  expect(
    (await f.root.chainsService.getNetworkProjection()).selection.chainId
  ).toBe("cosmoshub-4");
  await f.root.chainsService.selectChainWithAck("cardano-preview");
  await expect(
    f.send(
      new background.EnsureCompatibleAccountNetworkMsg(
        unsupported.vaultId,
        context.chainId,
        context.revision
      )
    )
  ).rejects.toThrow();
  expect(
    (await f.root.chainsService.getNetworkProjection()).selection.chainId
  ).toBe("cardano-preview");
});

test("two pending interactions cannot cross-approve; out-of-order rejection leaves the other captured operation live", async () => {
  const s = await switchFixture();
  const first = s.start();
  const a = await s.prompted.promise;
  const next = switchDeferred();
  s.setPromptListener(next.resolve);
  const second = s.start();
  const b = await next.promise;
  expect(a.data.operationId).not.toBe(b.data.operationId);
  s.w.external(false);
  await expect(
    s.w.send(
      new background.DecideAccountSwitchMsg(a.id, b.data.operationId, true)
    )
  ).rejects.toThrow();
  expect(first.settled()).toBe(false);
  expect(second.settled()).toBe(false);
  await s.decide(b, false);
  expect((await second.result).ok).toBe(false);
  await expect(
    s.w.send(new background.GetAccountSwitchStateMsg(a.id, a.data.operationId))
  ).resolves.toEqual({ active: true });
  await s.decide(a);
  expect(await first.result).toEqual({ ok: true });
});

test("incompatible import commits registered fallback before the new vault becomes selected", async () => {
  const f = await unlocked();
  const networkAtIdentityCommit = [];
  const stop = f.root.keyRingService.addIdentityTransitionHandler((event) => {
    if (event.reason === "create" && event.phase === "committed")
      networkAtIdentityCommit.push(f.root.chainsService.getNetworkProjection());
  });
  const imported = await f.send(
    new NewMnemonicKeyMsg(
      "abandon ".repeat(11) + "about",
      hd,
      "Imported 12 words"
    )
  );
  stop();
  expect(f.root.keyRingService.selectedVaultId).toBe(imported.vaultId);
  expect(networkAtIdentityCommit).toHaveLength(1);
  expect((await networkAtIdentityCommit[0]).selection.chainId).toBe(
    "cosmoshub-4"
  );
});

test("definite incompatible import failure compensates staged network without publishing a new wallet", async () => {
  const f = await unlocked();
  const before = (await f.root.chainsService.getNetworkProjection()).selection;
  const ids = f.root.keyRingService.getKeyInfos().map((info) => info.id);
  const vault = f.stores.get("vault"),
    set = vault.set.bind(vault);
  jest
    .spyOn(vault, "set")
    .mockImplementation((key, value) =>
      key.startsWith("persistence/v1/candidate/")
        ? Promise.reject(new Error("import candidate failure"))
        : set(key, value)
    );
  await expect(
    f.send(
      new NewMnemonicKeyMsg(
        "abandon ".repeat(11) + "about",
        hd,
        "Failed import"
      )
    )
  ).rejects.toThrow();
  expect(f.root.keyRingService.getKeyInfos().map((info) => info.id)).toEqual(
    ids
  );
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  expect((await f.root.chainsService.getNetworkProjection()).selection).toEqual(
    { chainId: before.chainId, revision: before.revision + 2 }
  );
});

async function delayedPublicHydrationFixture() {
  const f = await unlocked();
  const other = await f.send(new NewMnemonicKeyMsg(words, hd, "retained B"));
  const storage = f.stores.get("keyring-v2");
  await f.root.keyRingService.publicAddressCache.flush();
  const identity = f.root.keyRingService.publicAddressIdentity(
    f.id,
    "cardano-preview"
  );
  const retained = {
    ...identity,
    bech32Address: "addr_test_retained",
    ethereumHexAddress: "0xretained",
    state: "ready",
  };
  await storage.set("public-address-projection:v1", [retained]);
  // Recreate only the actual derivable projection to exercise cold storage;
  // router, vault/session, permissions, adapter and SDK remain production objects.
  const {
    PublicAddressCache,
  } = require("@keplr-wallet/background/build/keyring/public-address-cache");
  f.root.keyRingService.publicAddressCache = new PublicAddressCache(storage);
  const entered = switchDeferred(),
    release = switchDeferred();
  const get = storage.get.bind(storage);
  jest.spyOn(storage, "get").mockImplementation((key) => {
    if (key === "public-address-projection:v1") {
      entered.resolve();
      return release.promise;
    }
    return get(key);
  });
  const adapter = f.root.keyRingService.cardano,
    derive = adapter.getKey.bind(adapter);
  const calls = jest
    .spyOn(adapter, "getKey")
    .mockImplementation((chainId, id) => {
      if (id === f.id) throw new Error("transient public derivation failure");
      return derive(chainId, id);
    });
  return { f, other, identity, retained, entered, release, calls };
}

test("first failed settled row joins delayed retained hydration while SDK derivations start concurrently", async () => {
  const s = await delayedPublicHydrationFixture();
  let settled = false;
  const result = s.f
    .send(
      new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [
        s.f.id,
        s.other.vaultId,
      ])
    )
    .then((rows) => {
      settled = true;
      return rows;
    });
  await s.entered.promise;
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(s.calls.mock.calls.map(([, id]) => id)).toEqual([
    s.f.id,
    s.other.vaultId,
  ]);
  expect(settled).toBe(false);
  s.release.resolve([s.retained]);
  const rows = await result;
  expect(rows[0]).toMatchObject({
    status: "rejected",
    vaultId: s.f.id,
    cached: {
      bech32Address: "addr_test_retained",
      ethereumHexAddress: "0xretained",
    },
  });
  expect(rows[1]).toMatchObject({
    status: "fulfilled",
    vaultId: s.other.vaultId,
  });
  const cache = s.f.root.keyRingService.publicAddressCache;
  await cache.flush();
  expect(cache.get(s.identity)).toMatchObject({
    bech32Address: "addr_test_retained",
    state: "stale",
    error: "unavailable",
  });
});

test.each(["lock", "delete"])(
  "%s while failed-row hydration awaits revokes cached publication",
  async (change) => {
    const s = await delayedPublicHydrationFixture();
    const result = s.f.send(
      new GetCosmosKeysForEachVaultSettledMsg("cardano-preview", [s.f.id])
    );
    await s.entered.promise;
    if (change === "lock") await s.f.send(new LockKeyRingMsg());
    else await s.f.send(new DeleteKeyRingMsg(s.f.id, password));
    s.release.resolve([s.retained]);
    const rows = await result;
    expect(rows[0].status).toBe("rejected");
    expect(rows[0].cached).toBeUndefined();
    expect(rows[0].value).toBeUndefined();
    await s.f.root.keyRingService.publicAddressCache.flush();
    expect(
      s.f.root.keyRingService.publicAddressCache.get(s.identity)
    ).toBeUndefined();
  }
);

test("actual suggested Cardano registration keeps normal handlers and skips secp finalization; Cosmos callback retained", async () => {
  const f = await unlocked();
  const chains = f.root.chainsService;
  const finalize = jest.spyOn(f.root.keyRingService, "needKeyCoinTypeFinalize");
  const seen = [];
  chains.addChainSuggestedHandler(async (chainInfo) => {
    seen.push(chainInfo.chainId);
  });
  const template = chains.getChainInfo("cardano-preview");
  await chains.addSuggestedChainInfo({
    ...template,
    chainId: "cardano-mainnet",
    chainName: "Native Mainnet Fixture",
    updateFromRepoDisabled: true,
  });
  expect(finalize).not.toHaveBeenCalled();
  expect(seen).toContain("cardano-mainnet");
  expect(chains.resolveRegisteredChainFamily("cardano-mainnet")).toMatchObject({
    family: "cardano",
    network: "mainnet",
  });
  const rows = await f.send(
    new GetCosmosKeysForEachVaultSettledMsg("cardano-mainnet", [f.id])
  );
  expect(rows[0].status).toBe("fulfilled");
  expect(rows[0].value.bech32Address).toMatch(/^addr1/);
  await chains.addSuggestedChainInfo({
    ...chains.getChainInfo("cosmoshub-4"),
    chainId: "cosmos-fixture-1",
    chainName: "Cosmos Fixture",
    updateFromRepoDisabled: true,
  });
  expect(finalize).toHaveBeenCalledWith(f.id, "cosmos-fixture-1");
  expect(seen).toContain("cosmos-fixture-1");
});
