const { unlocked, installHttp } = require("./cardano-transaction-fixture.cjs");
const {
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  DiscardSendAdaTxDraftMsg,
  IsCardanoReadyMsg,
  LockKeyRingMsg,
  getCardanoHandler,
} = require("@keplr-wallet/background");
let http;
beforeEach(() => {
  http = installHttp();
});
afterEach(async () => {
  await http.cleanup();
});

async function draftFixture(amount = "2000000", account = 0) {
  const f = await unlocked(account);
  await f.root.cardanoService.ensureReady();
  const addresses = await f.root.cardanoService.getManager().getAddresses();
  const to = addresses[0].address;
  const manager = f.root.cardanoService.getManager();
  let tx;
  const original = manager.buildSendAdaTxDraftOutcome.bind(manager);
  const capture = jest
    .spyOn(manager, "buildSendAdaTxDraftOutcome")
    .mockImplementation(async (...args) => {
      const result = await original(...args);
      tx = result.tx;
      return result;
    });
  let draft;
  try {
    draft = await f.send(
      new BuildSendAdaTxDraftMsg(to, amount, "public memo", "cardano-preview")
    );
  } finally {
    capture.mockRestore();
  }
  return { ...f, to, draft, manager, tx };
}

test("actual public root builds genuine SDK body and issues detached explicit approval challenge without transport", async () => {
  const f = await draftFixture();
  expect(f.draft.kind).toBe("draft");
  expect(f.draft.expiresAt - f.draft.createdAt).toBe(600000);
  expect(f.draft.bodyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(f.draft.payloadHash).toMatch(/^[a-f0-9]{64}$/);
  expect(f.draft.summaryHash).toMatch(/^[a-f0-9]{64}$/);
  expect(f.draft.summary.total).toBe(
    (2000000n + BigInt(f.draft.summary.fee)).toString()
  );
  expect(f.draft.owner).toEqual({
    vaultId: f.id,
    accountIndex: 0,
    fullChainId: "cardano-preview",
  });
  expect(Object.keys(f.draft.owner).sort()).toEqual([
    "accountIndex",
    "fullChainId",
    "vaultId",
  ]);
  expect(await f.send(new IsCardanoReadyMsg())).toBe(true);
  // Returned snapshots are detached; changing the UI copy cannot change approved values.
  const saved = JSON.parse(JSON.stringify(f.draft));
  f.draft.summary.amount = "999";
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  expect(approval.summary).toEqual(saved.summary);
  expect(approval.bodyHash).toBe(saved.bodyHash);
  expect(approval.approvalId).toMatch(/^[a-f0-9]{32}$/);
  const second = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  expect(second.approvalId).not.toBe(approval.approvalId);
  expect(http.posts).toEqual([]);
  expect(http.unknown).toEqual([]);
  expect(http.calls.some((c) => c.path === "epochs/latest/parameters")).toBe(
    true
  );
});

test("real minimum violation returns no draft or challenge", async () => {
  const f = await draftFixture("0");
  expect(f.draft.kind).toBe("minimum_violation");
  expect(BigInt(f.draft.minimumOutputLovelace)).toBeGreaterThan(0n);
  expect(f.draft.draftId).toBeUndefined();
  expect(http.posts).toEqual([]);
});

test("wrong full chain, discarded, expired and revoked drafts refuse", async () => {
  const f = await draftFixture();
  await expect(
    f.send(
      new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preprod")
    )
  ).rejects.toThrow();
  const clock = jest.spyOn(Date, "now").mockReturnValue(f.draft.expiresAt);
  try {
    await expect(
      f.send(
        new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
      )
    ).rejects.toThrow();
  } finally {
    clock.mockRestore();
  }
  await f.send(
    new DiscardSendAdaTxDraftMsg(f.draft.draftId, "cardano-preview")
  );
  await expect(
    f.send(
      new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
    )
  ).rejects.toThrow();
  const next = await f.send(
    new BuildSendAdaTxDraftMsg(f.to, "2000000", undefined, "cardano-preview")
  );
  await f.send(new LockKeyRingMsg());
  await expect(
    f.send(
      new RequestSendAdaTxDraftApprovalMsg(next.draftId, "cardano-preview")
    )
  ).rejects.toThrow();
  expect(http.posts).toEqual([]);
});

test("transaction handler rejects external requests and subclass dispatch", async () => {
  const f = await unlocked();
  const handler = getCardanoHandler(f.root.cardanoService);
  const msg = new BuildSendAdaTxDraftMsg(
    "public",
    "1",
    undefined,
    "cardano-preview"
  );
  expect(() => handler({ isInternalMsg: false }, msg)).toThrow("internal");
  class Forged extends BuildSendAdaTxDraftMsg {}
  expect(() =>
    handler(
      { isInternalMsg: true },
      new Forged("public", "1", undefined, "cardano-preview")
    )
  ).toThrow("Unknown");
  expect(msg.approveExternal()).toBe(false);
  expect(http.posts).toEqual([]);
});

test("independent CSL body hash and inaccessible stored summary ignores forged public mutation", async () => {
  const f = await draftFixture();
  const { Serialization } = require("@cardano-sdk/core");
  const bodyCbor = Serialization.TransactionBody.fromCore(
    (await f.tx.inspect()).body
  ).toCbor();
  expect(f.root.cardanoService.transactions).toBeUndefined();
  const CSL = require("@emurgo/cardano-serialization-lib-nodejs");
  const body = CSL.TransactionBody.from_bytes(Buffer.from(bodyCbor, "hex"));
  expect(
    Buffer.from(CSL.hash_transaction(body).to_bytes()).toString("hex")
  ).toBe(f.draft.bodyHash);
  expect(body.inputs().len()).toBeGreaterThan(0);
  expect(body.outputs().len()).toBeGreaterThan(0);
  body.free();
  f.draft.summary.amount = "999";
  f.root.cardanoService.transactions = {
    drafts: new Map([[f.draft.draftId, { publicDraft: f.draft }]]),
  };
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  expect(approval.summary.amount).toBe("2000000");
  expect(http.posts).toEqual([]);
});

test("lock during genuine SDK HTTP build refuses completion", async () => {
  const f = await unlocked();
  const pause = http.pauseAt("epochs/latest/parameters");
  // Destination from the public K01 account; only external HTTP is delayed.
  await f.root.cardanoService.ensureReady();
  const addresses = await f.root.cardanoService.getManager().getAddresses();
  const building = f.send(
    new BuildSendAdaTxDraftMsg(
      addresses[0].address,
      "2000000",
      undefined,
      "cardano-preview"
    )
  );
  const refused = expect(building).rejects.toThrow();
  await pause.entered;
  await f.send(new LockKeyRingMsg());
  pause.release();
  await refused;
  expect(http.posts).toEqual([]);
});

test("request assets are captured before asynchronous work and fingerprint is required", async () => {
  const f = await unlocked();
  await f.root.cardanoService.ensureReady();
  const addresses = await f.root.cardanoService.getManager().getAddresses();
  const request = {
    to: addresses[0].address,
    amount: "2000000",
    chainId: "cardano-preview",
    assets: [],
  };
  const building = f.root.cardanoService.buildSendAdaTxDraft(request);
  request.amount = "999";
  request.assets.push({ assetId: "ff".repeat(28) + "aa", amount: "1" });
  const draft = await building;
  expect(draft.summary.amount).toBe("2000000");
  expect(draft.summary.assets).toEqual([]);
  const {
    fingerprintCardanoTransactionBody,
  } = require("@keplr-wallet/cardano");
  expect(() => fingerprintCardanoTransactionBody(undefined)).toThrow(
    "unavailable"
  );
  expect(http.posts).toEqual([]);
});

test("actual approved SDK signing and one actual synthetic POST with independent CSL oracle", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await draftFixture();
  const {
    ConfirmSendAdaTxDraftMsg,
    RequestSendAdaTxDraftApprovalMsg,
  } = require("@keplr-wallet/background");
  const { password } = require("./cardano-transaction-fixture.cjs");
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  const message = new ConfirmSendAdaTxDraftMsg(
    approval.approvalId,
    approval.summaryHash,
    approval.payloadHash,
    password,
    "cardano-preview"
  );
  const results = await Promise.allSettled([f.send(message), f.send(message)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(http.posts).toEqual(["tx/submit"]);
  const submitted = http.calls.find((c) => c.cbor);
  const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
    submitted.cbor,
    approval
  );
  const receipt = results.find((r) => r.status === "fulfilled").value;
  expect(receipt.txId).toBe(oracle.txId);
  expect(receipt.txId).toBe(approval.bodyHash);
  expect(receipt.owner).toEqual(approval.owner);
  expect(receipt.status).toBe("accepted");
  expect(oracle.body.fee().to_str()).toBe(approval.summary.fee);
  expect(oracle.body.outputs().len()).toBeGreaterThanOrEqual(1);
  expect(http.unknown).toEqual([]);
});

test("nonzero selected account signs actual approved body with independent account7 witness", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await draftFixture("2000000", 7);
  const { ConfirmSendAdaTxDraftMsg } = require("@keplr-wallet/background");
  const { password } = require("./cardano-transaction-fixture.cjs");
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  const receipt = await f.send(
    new ConfirmSendAdaTxDraftMsg(
      approval.approvalId,
      approval.summaryHash,
      approval.payloadHash,
      password,
      "cardano-preview"
    )
  );
  const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
    http.calls.find((c) => c.cbor).cbor,
    approval,
    7
  );
  expect(receipt.txId).toBe(oracle.txId);
  expect(receipt.owner.accountIndex).toBe(7);
  expect(http.posts).toEqual(["tx/submit"]);
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
async function confirmationFixture() {
  const f = await draftFixture();
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  const { ConfirmSendAdaTxDraftMsg } = require("@keplr-wallet/background");
  const { password } = require("./cardano-transaction-fixture.cjs");
  return {
    ...f,
    approval,
    message: new ConfirmSendAdaTxDraftMsg(
      approval.approvalId,
      approval.summaryHash,
      approval.payloadHash,
      password,
      "cardano-preview"
    ),
  };
}
test.each([
  "approvalId",
  "expectedSummaryHash",
  "expectedPayloadHash",
  "password",
  "chainId",
])("refuses untrusted confirmation without actual POST", async (field) => {
  const f = await confirmationFixture();
  f.message[field] =
    field === "password"
      ? "incorrect"
      : field === "chainId"
      ? "cardano-preprod"
      : "00".repeat(field === "approvalId" ? 16 : 32);
  await expect(f.send(f.message)).rejects.toThrow();
  expect(http.posts).toEqual([]);
});
test("awaited real boolean false and synchronous duplicate reservation", async () => {
  const f = await confirmationFixture();
  const gate = deferred(),
    entered = deferred();
  const original = f.root.keyRingService.checkUserPassword.bind(
    f.root.keyRingService
  );
  const spy = jest
    .spyOn(f.root.keyRingService, "checkUserPassword")
    .mockImplementation(async (value) => {
      const valid = await original(value);
      entered.resolve();
      await gate.promise;
      return valid;
    });
  try {
    const confirm = f.send(f.message);
    const refused = expect(confirm).rejects.toThrow();
    await entered.promise;
    await expect(f.send(f.message)).rejects.toThrow("approval unavailable");
    await f.send(new LockKeyRingMsg());
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
});
test.each([
  "inspectSendSigningSnapshot",
  "sign",
  "validateSendSignedTransaction",
])("suppresses actual SDK work after owner lock", async (method) => {
  const f = await confirmationFixture();
  const gate = deferred(),
    entered = deferred();
  const target = method === "sign" ? f.tx : f.manager;
  const original = target[method].bind(target);
  const spy = jest.spyOn(target, method).mockImplementation(async (...args) => {
    const value = await original(...args);
    entered.resolve();
    await gate.promise;
    return value;
  });
  try {
    const confirming = f.send(f.message);
    const refused = expect(confirming).rejects.toThrow();
    await entered.promise;
    await f.send(new LockKeyRingMsg());
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
});
test("actual inspected body mutation before signing refuses", async () => {
  const f = await confirmationFixture();
  const inspected = await f.tx.inspect();
  inspected.body.fee += 1n;
  await expect(f.send(f.message)).rejects.toThrow("body changed");
  expect(http.posts).toEqual([]);
});
test("revoke after durable write prevents provider dispatch", async () => {
  const f = await confirmationFixture();
  const store = f.stores.get("cardano.outgoing.v1");
  const gate = deferred(),
    entered = deferred(),
    original = store.set.bind(store);
  const spy = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      await original(key, value);
      if (key.startsWith("intent/")) {
        entered.resolve();
        await gate.promise;
      }
    });
  try {
    const confirming = f.send(f.message);
    const refused = expect(confirming).rejects.toThrow();
    await entered.promise;
    await f.send(new LockKeyRingMsg());
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
    const intents = (await store.listKeys()).filter((k) =>
      k.startsWith("intent/")
    );
    expect(intents).toHaveLength(1);
    expect((await store.get(intents[0])).owner.vaultId).toBe(f.id);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
});
test("actual shared limiter queue revocation consumes no dispatch ticket or POST", async () => {
  const f = await confirmationFixture();
  const Bottleneck = require("bottleneck");
  const original = Bottleneck.prototype.schedule,
    gate = deferred(),
    entered = deferred();
  const spy = jest
    .spyOn(Bottleneck.prototype, "schedule")
    .mockImplementation(function (task) {
      return original.call(this, async () => {
        entered.resolve();
        await gate.promise;
        return task();
      });
    });
  try {
    const confirming = f.send(f.message);
    const refused = expect(confirming).rejects.toThrow();
    await entered.promise;
    await f.send(new LockKeyRingMsg());
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
});

test("stored actual SDK own-address context cannot mutate across approval", async () => {
  const f = await confirmationFixture();
  const inspection = await f.tx.inspect();
  inspection.ownAddresses[0].index += 1;
  await expect(f.send(f.message)).rejects.toThrow("body changed");
  expect(http.posts).toEqual([]);
});
test("owner revocation suppresses challenge publication", async () => {
  const f = await draftFixture(),
    gate = deferred(),
    entered = deferred();
  const original = f.tx.inspect.bind(f.tx);
  const spy = jest.spyOn(f.tx, "inspect").mockImplementation(async () => {
    const value = await original();
    entered.resolve();
    await gate.promise;
    return value;
  });
  try {
    const request = f.send(
      new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
    );
    const refused = expect(request).rejects.toThrow();
    await entered.promise;
    await f.send(new LockKeyRingMsg());
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
  } finally {
    gate.resolve();
    spy.mockRestore();
  }
});
test("changed auxiliary metadata after actual sign refuses before intent", async () => {
  const f = await confirmationFixture();
  const { Serialization } = require("@cardano-sdk/core");
  const original = f.tx.sign.bind(f.tx);
  const spy = jest.spyOn(f.tx, "sign").mockImplementation(async () => {
    const signed = await original(),
      parsed = Serialization.Transaction.fromCbor(signed.cbor);
    parsed.setAuxiliaryData(
      Serialization.AuxiliaryData.fromCore({
        blob: new Map([[674n, new Map([["msg", ["mutated"]]])]]),
      })
    );
    return { ...signed, cbor: parsed.toCbor() };
  });
  try {
    await expect(f.send(f.message)).rejects.toThrow("auxiliary data mismatch");
    expect(http.posts).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});
test("accepted SDK POST followed by owner lock keeps captured A durable exclusion", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await confirmationFixture(),
    paused = http.pauseAt("tx/submit");
  const confirming = f.send(f.message),
    refused = expect(confirming).rejects.toThrow();
  try {
    await paused.entered;
    expect(http.posts).toEqual(["tx/submit"]);
    await f.send(new LockKeyRingMsg());
    paused.release();
    await refused;
    const store = f.stores.get("cardano.outgoing.v1");
    const intents = (await store.listKeys()).filter((k) =>
      k.startsWith("intent/")
    );
    expect(intents).toHaveLength(1);
    expect((await store.get(intents[0])).owner).toEqual(f.approval.owner);
    const outcomes = await Promise.all(
      (await store.listKeys())
        .filter((k) => k.startsWith("outcome/"))
        .map((k) => store.get(k))
    );
    expect(
      outcomes.some((o) => o.phase === "accepted" || o.phase === "unknown")
    ).toBe(true);
  } finally {
    paused.release();
  }
});
test("accepted transport then receipt persistence fault retains known txId for status-only restart", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await confirmationFixture(),
    store = f.stores.get("cardano.outgoing.v1");
  const original = store.set.bind(store);
  const fault = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      if (key.startsWith("outcome/"))
        throw new Error("public receipt persistence fault");
      return original(key, value);
    });
  try {
    await expect(f.send(f.message)).rejects.toThrow(
      "receipt persistence fault"
    );
  } finally {
    fault.mockRestore();
  }
  expect(http.posts).toEqual(["tx/submit"]);
  const intentKey = (await store.listKeys()).find((k) =>
    k.startsWith("intent/")
  );
  expect((await store.get(intentKey)).txId).toBe(f.approval.bodyHash);
  f.root.dispose();
  f.root.phishingListService.stop();
  f.router.unlisten();
  const { setup, password } = require("./cardano-transaction-fixture.cjs");
  const restart = await setup({ sharedStores: f.stores });
  await restart.ready;
  const { UnlockKeyRingMsg } = require("@keplr-wallet/background");
  await restart.send(new UnlockKeyRingMsg(password));
  await restart.root.cardanoService.ensureReady();
  await require("rxjs").firstValueFrom(
    restart.root.cardanoService.getManager().getWallet().transactions.history$
  );
  const records = await restart.root.cardanoService.reconcileOutgoing();
  expect(records).toHaveLength(1);
  expect(records[0].intent.txId).toBe(f.approval.bodyHash);
  expect(
    await restart.root.cardanoService.getHasOutgoingPendingSpend(
      "cardano-preview"
    )
  ).toBe(true);
  expect(http.posts).toEqual(["tx/submit"]);
  expect(http.calls.some((c) => c.path === `txs/${f.approval.bodyHash}`)).toBe(
    true
  );
});
test("accepted transaction cannot replay or leak private SDK dispatch through retained/generic requests", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await confirmationFixture();
  const receipt = await f.send(f.message),
    wallet = f.manager.getWallet();
  const cbor = http.calls.find((c) => c.cbor).cbor;
  await expect(
    wallet.txSubmitProvider.submitTx({ signedTransaction: cbor })
  ).rejects.toThrow();
  await expect(
    f.manager
      .getChainHistoryProvider()
      .request("tx/submit", { method: "POST", body: Buffer.from(cbor, "hex") })
  ).rejects.toThrow();
  await expect(f.tx.sign()).rejects.toThrow();
  await expect(f.send(f.message)).rejects.toThrow("approval unavailable");
  expect(receipt.txId).toBe(f.approval.bodyHash);
  expect(http.posts).toEqual(["tx/submit"]);
});

test("actual installed SDK startup-unsubmitted, unconfirmed and rollback reemitters cannot renew provider permits", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await confirmationFixture();
  await f.send(f.message);
  const cbor = http.calls.find((c) => c.cbor).cbor;
  const { Serialization } = require("@cardano-sdk/core");
  const core = Serialization.Transaction.fromCbor(cbor).toCore();
  const tx = { ...core, cbor, context: {}, slot: 99999 };
  const { of, EMPTY, Subject, BehaviorSubject } = require("rxjs");
  const rollback$ = new Subject(),
    inFlight$ = new BehaviorSubject([]);
  const reemitter = require("@cardano-sdk/wallet").createTransactionReemitter({
    transactions: {
      rollback$,
      outgoing: { onChain$: EMPTY, submitting$: EMPTY, inFlight$ },
    },
    stores: {
      inFlightTransactions: { get: () => of([tx]) },
      volatileTransactions: { get: () => of([tx]), set: () => EMPTY },
    },
    tipSlot$: of(100000),
    genesisParameters$: of({
      securityParameter: 432,
      activeSlotsCoefficient: 0.05,
      slotLength: 1,
    }),
    maxInterval: 1,
    logger: { debug() {}, error() {} },
  });
  const pending = [],
    sources = [];
  const subscription = reemitter.reemit$.subscribe((emitted) => {
    sources.push(emitted);
    pending.push(
      f.manager
        .getWallet()
        .submitTx(emitted, { mightBeAlreadySubmitted: true })
        .then(
          () => ({ accepted: true }),
          (error) => ({ error })
        )
    );
  });
  try {
    expect(sources).toHaveLength(1);
    expect((await Promise.all(pending.splice(0)))[0].error).toBeDefined();
    inFlight$.next([{ ...tx, submittedAt: 1 }]);
    expect(sources).toHaveLength(2);
    expect((await Promise.all(pending.splice(0)))[0].error).toBeDefined();
    rollback$.next(core);
    expect(sources).toHaveLength(3);
    expect((await Promise.all(pending.splice(0)))[0].error).toBeDefined();
    expect(http.posts).toEqual(["tx/submit"]);
  } finally {
    subscription.unsubscribe();
    rollback$.complete();
    inFlight$.complete();
  }
});

test("actual draft SDK witnesser failure cleans pre-intent reservation", async () => {
  const f = await confirmationFixture();
  const spy = jest
    .spyOn(f.manager.getWallet().witnesser, "witness")
    .mockRejectedValueOnce(new Error("public synthetic witnesser fault"));
  try {
    await expect(f.send(f.message)).rejects.toThrow("witnesser fault");
  } finally {
    spy.mockRestore();
  }
  expect(
    await f.root.cardanoService.getHasOutgoingPendingSpend("cardano-preview")
  ).toBe(false);
  expect(await f.stores.get("cardano.outgoing.v1").listKeys()).toEqual([]);
  expect(
    (
      await f.send(
        new BuildSendAdaTxDraftMsg(
          f.to,
          "2000000",
          undefined,
          "cardano-preview"
        )
      )
    ).kind
  ).toBe("draft");
  expect(http.posts).toEqual([]);
});
test("actual SDK transport failure keeps ambiguous durable exclusion", async () => {
  const f = await confirmationFixture();
  await expect(f.send(f.message)).rejects.toThrow();
  expect(http.posts).toEqual(["tx/submit"]);
  expect(
    await f.root.cardanoService.getHasOutgoingPendingSpend("cardano-preview")
  ).toBe(true);
  const records = await f.root.cardanoService.reconcileOutgoing();
  expect(records[0].status).toBe("unknown");
  expect(records[0].intent.owner).toEqual(f.approval.owner);
});
test("actual draft SDK witnesser cannot add signing paths or extra signers", async () => {
  const f = await confirmationFixture(),
    witnesser = f.manager.getWallet().witnesser;
  const original = witnesser.witness.bind(witnesser);
  const spy = jest
    .spyOn(witnesser, "witness")
    .mockImplementation((tx, context, options) =>
      original(tx, context, {
        ...options,
        additionalKeyPaths: [{ role: 1, index: 4 }],
      })
    );
  try {
    await expect(f.send(f.message)).rejects.toThrow("context mismatch");
    expect(http.posts).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});
test("challenge cannot outlive awaited real password verification", async () => {
  const f = await confirmationFixture(),
    gate = deferred(),
    entered = deferred();
  const original = f.root.keyRingService.checkUserPassword.bind(
    f.root.keyRingService
  );
  const spy = jest
    .spyOn(f.root.keyRingService, "checkUserPassword")
    .mockImplementation(async (value) => {
      const valid = await original(value);
      entered.resolve();
      await gate.promise;
      return valid;
    });
  let now;
  try {
    const confirming = f.send(f.message),
      refused = expect(confirming).rejects.toThrow("expired");
    await entered.promise;
    now = jest.spyOn(Date, "now").mockReturnValue(f.approval.expiresAt);
    gate.resolve();
    await refused;
    expect(http.posts).toEqual([]);
  } finally {
    now?.mockRestore();
    gate.resolve();
    spy.mockRestore();
  }
});

test.each(["revoke", "missing", "read-error"])(
  "never obtains a transport permit before acknowledged exact readback",
  async (fault) => {
    const f = await confirmationFixture(),
      store = f.stores.get("cardano.outgoing.v1");
    const original = store.get.bind(store);
    const spy = jest.spyOn(store, "get").mockImplementation(async (key) => {
      const value = await original(key);
      if (key.startsWith("intent/") && value) {
        if (fault === "revoke") await f.send(new LockKeyRingMsg());
        if (fault === "missing") return undefined;
        if (fault === "read-error")
          throw new Error("synthetic readback failure");
      }
      return value;
    });
    try {
      await expect(f.send(f.message)).rejects.toThrow();
      expect(http.posts).toEqual([]);
      expect(
        (await store.listKeys()).filter((k) => k.startsWith("intent/"))
      ).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  }
);

test("owner revoke before provider entry refuses before SDK fetch", async () => {
  const f = await confirmationFixture();
  const original = f.manager.submitTx.bind(f.manager);
  const spy = jest
    .spyOn(f.manager, "submitTx")
    .mockImplementation(async (...args) => {
      await f.send(new LockKeyRingMsg());
      return original(...args);
    });
  try {
    await expect(f.send(f.message)).rejects.toThrow();
    expect(http.posts).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

test.each(["ensureReady", "getAddresses", "inspect"])(
  "suppresses draft publication after owner revoke",
  async (method) => {
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    const manager = f.root.cardanoService.getManager();
    const to = (await manager.getAddresses())[0].address;
    const target = method === "ensureReady" ? f.root.cardanoService : manager;
    const gate = deferred(),
      entered = deferred();
    let spy;
    if (method === "inspect") {
      const original = manager.buildSendAdaTxDraftOutcome.bind(manager);
      spy = jest
        .spyOn(manager, "buildSendAdaTxDraftOutcome")
        .mockImplementation(async (...args) => {
          const result = await original(...args),
            inspect = result.tx.inspect.bind(result.tx);
          result.tx.inspect = async (...values) => {
            const value = await inspect(...values);
            entered.resolve();
            await gate.promise;
            return value;
          };
          return result;
        });
    } else {
      const original = target[method].bind(target);
      spy = jest.spyOn(target, method).mockImplementation(async (...args) => {
        const value = await original(...args);
        entered.resolve();
        await gate.promise;
        return value;
      });
    }
    try {
      const building = f.send(
        new BuildSendAdaTxDraftMsg(to, "2000000", undefined, "cardano-preview")
      );
      const refused = expect(building).rejects.toThrow();
      await entered.promise;
      await f.send(new LockKeyRingMsg());
      gate.resolve();
      await refused;
      expect(http.posts).toEqual([]);
    } finally {
      gate.resolve();
      spy.mockRestore();
    }
  }
);

test("independently verifies native asset recipient and change conservation after real approved signing", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true, nativeAsset: true });
  const f = await unlocked();
  await f.root.cardanoService.ensureReady();
  const manager = f.root.cardanoService.getManager(),
    to = (await manager.getAddresses())[0].address;
  const draft = await f.root.cardanoService.buildSendAdaTxDraft({
    to,
    amount: "2000000",
    memo: "public memo",
    chainId: "cardano-preview",
    assets: [{ assetId: "ff".repeat(28) + "aa", amount: "3" }],
  });
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(draft.draftId, "cardano-preview")
  );
  const { ConfirmSendAdaTxDraftMsg } = require("@keplr-wallet/background");
  const { password } = require("./cardano-transaction-fixture.cjs");
  const receipt = await f.send(
    new ConfirmSendAdaTxDraftMsg(
      approval.approvalId,
      approval.summaryHash,
      approval.payloadHash,
      password,
      "cardano-preview"
    )
  );
  const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
    http.calls.find((c) => c.cbor).cbor,
    approval
  );
  expect(receipt.txId).toBe(oracle.txId);
  expect(http.posts).toEqual(["tx/submit"]);
  expect(http.unknown).toEqual([]);
});

test.each(["signed$", "inFlight$"])(
  "owner revoke during real SDK stream read refuses signing",
  async (stream) => {
    const f = await confirmationFixture(),
      wallet = f.manager.getWallet();
    const { mergeMap } = require("rxjs/operators");
    const gate = deferred(),
      entered = deferred();
    const original = wallet.transactions.outgoing[stream];
    const delayed = original.pipe(
      mergeMap(async (value) => {
        entered.resolve();
        await gate.promise;
        return value;
      })
    );
    const spy = jest.spyOn(f.manager, "getWallet").mockReturnValue({
      ...wallet,
      transactions: {
        ...wallet.transactions,
        outgoing: { ...wallet.transactions.outgoing, [stream]: delayed },
      },
    });
    try {
      const confirming = f.send(f.message),
        refused = expect(confirming).rejects.toThrow();
      await entered.promise;
      await f.send(new LockKeyRingMsg());
      gate.resolve();
      await refused;
      expect(http.posts).toEqual([]);
    } finally {
      gate.resolve();
      spy.mockRestore();
    }
  }
);

test.each([
  "vaultId",
  "accountIndex",
  "fullChainId",
  "authorityRevision",
  "vaultSessionEpoch",
  "selectionEpoch",
  "runtimeGeneration",
  "configGeneration",
])(
  "exact captured owner cannot change across password await",
  async (field) => {
    const f = await confirmationFixture(),
      gate = deferred(),
      entered = deferred();
    const password = f.root.keyRingService.checkUserPassword.bind(
      f.root.keyRingService
    );
    const check = jest
      .spyOn(f.root.keyRingService, "checkUserPassword")
      .mockImplementation(async (value) => {
        const result = await password(value);
        entered.resolve();
        await gate.promise;
        return result;
      });
    let owner;
    try {
      const confirming = f.send(f.message),
        refused = expect(confirming).rejects.toThrow("owner revoked");
      await entered.promise;
      const actual = f.root.cardanoService.getOwner();
      owner = jest.spyOn(f.root.cardanoService, "getOwner").mockReturnValue({
        ...actual,
        [field]:
          typeof actual[field] === "number"
            ? actual[field] + 1
            : actual[field] + "-changed",
      });
      gate.resolve();
      await refused;
      expect(http.posts).toEqual([]);
    } finally {
      gate.resolve();
      owner?.mockRestore();
      check.mockRestore();
    }
  }
);

test("public signAndSubmit bridges the approved confirmation signing and denies missing password/approval", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await draftFixture();
  const { signAndSubmit } = require("@keplr-wallet/cardano");
  const { password } = require("./cardano-transaction-fixture.cjs");
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  const confirmation = {
    approvalId: approval.approvalId,
    expectedSummaryHash: approval.summaryHash,
    expectedPayloadHash: approval.payloadHash,
    password,
    chainId: "cardano-preview",
  };
  await expect(
    signAndSubmit({
      coordinator: f.root.cardanoService,
      confirmation: { ...confirmation, password: "" },
    })
  ).rejects.toThrow("password required");
  await expect(
    signAndSubmit({
      coordinator: f.root.cardanoService,
      confirmation: { ...confirmation, approvalId: "0".repeat(32) },
    })
  ).rejects.toThrow();
  expect(http.posts).toEqual([]);
  const receipt = await signAndSubmit({
    coordinator: f.root.cardanoService,
    confirmation,
  });
  const submitted = http.calls.find((c) => c.cbor);
  const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
    submitted.cbor,
    approval
  );
  expect(receipt).toMatchObject({
    txId: oracle.txId,
    owner: approval.owner,
    status: "accepted",
  });
  expect(http.posts).toEqual(["tx/submit"]);
  await expect(
    signAndSubmit({ coordinator: f.root.cardanoService, confirmation })
  ).rejects.toThrow();
  expect(http.posts).toHaveLength(1);
});

test("real helper buildTx/buildTransaction/delegation finalize and submit cannot bypass approval", async () => {
  const f = await draftFixture();
  const { CardanoApi, Wallet } = require("@keplr-wallet/cardano");
  const { Cardano, Serialization } = require("@cardano-sdk/core");
  const output = { address: f.to, value: { coins: 2000000n } };
  const tx = await CardanoApi.buildTx({
    output,
    auxiliaryData: {
      blob: new Map([[674n, new Map([["msg", ["public memo"]]])]]),
    },
    walletManager: f.manager,
  });
  const inspected = await tx.inspect();
  expect(
    inspected.body.outputs.some(
      (o) => o.address === f.to && o.value.coins === 2000000n
    )
  ).toBe(true);
  await expect(tx.sign()).rejects.toThrow("authorization required");
  const built = await Wallet.buildTransaction(
    { outputs: new Set([output]) },
    f.manager
  );
  expect(built.minimumCoinQuantities.size).toBeGreaterThan(0);
  await expect(f.manager.finalizeTx({ tx: built.transaction })).rejects.toThrow(
    "authorization required"
  );
  const pool = Cardano.PoolId.fromKeyHash("11".repeat(28));
  const delegation = await Wallet.buildDelegation(f.manager.getWallet(), pool);
  expect(
    delegation.certificates.some(
      (c) => c.__typename === Cardano.CertificateType.StakeDelegation
    )
  ).toBe(true);
  const initialized = await Wallet.buildTransaction(
    { ...delegation, outputs: new Set([output]) },
    f.manager
  );
  await expect(
    f.manager.finalizeTx({ tx: initialized.transaction })
  ).rejects.toThrow("authorization required");
  await expect(
    f.manager.signAndSubmitTx({ ...delegation, outputs: new Set([output]) })
  ).rejects.toThrow("authorization required");
  await expect(CardanoApi.submitTx("00", f.manager)).rejects.toBeDefined();
  expect(http.posts).toEqual([]);
});

test("real SDK preserves conservative exhausted maxADA probe while48m is feasible and never signs", async () => {
  // A real funding outpoint belongs to one address. The shared transaction fixture
  // returns the same outpoint for every address; make this max-balance fixture
  // canonical without replacing the wallet, builder or input selection SDK.
  const originalFetch = http.fetchSpy.getMockImplementation();
  let fundedAddress;
  http.fetchSpy.mockImplementation(async (...args) => {
    const response = await originalFetch(...args);
    const path = new URL(String(args[0])).pathname;
    if (/\/addresses\/[^/]+\/utxos$/.test(path)) {
      const address = path.split("/").slice(-2)[0];
      fundedAddress ??= address;
      if (address !== fundedAddress)
        return new Response("[]", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
    }
    return response;
  });
  const f = await draftFixture();
  const balance = await f.manager.getBalance();
  const actualEstimate = f.root.cardanoService.estimateSendAda.bind(
    f.root.cardanoService
  );
  const observed = [];
  const observation = jest
    .spyOn(f.root.cardanoService, "estimateSendAda")
    .mockImplementation(async (request) => {
      try {
        const result = await actualEstimate(request);
        observed.push({ amount: request.amount, result });
        return result;
      } catch (error) {
        observed.push({ amount: request.amount, error: error.message });
        throw error;
      }
    });
  const max = await f.root.cardanoService.getMaxSpendableAda({
    sender: f.to,
    chainId: "cardano-preview",
    memo: "maximum",
  });
  observation.mockRestore();
  const feasibleEstimate = await f.root.cardanoService.estimateSendAda({
    to: f.to,
    amount: "48000000",
    chainId: "cardano-preview",
    memo: "maximum",
  });
  const changeMinimum =
    require("@keplr-wallet/cardano").CardanoApi.minAdaRequired(
      { address: f.to, value: { coins: 1000000n } },
      4310n
    );
  console.info("feasible actual48m SDK fee/minimum", {
    feasibleEstimate,
    changeMinimum,
  });
  console.info("public synthetic source maxADA observations", {
    balance: balance.utxo.available.coins.toString(),
    max,
    observed,
  });
  expect(max).toBe("0");
  expect(observed).toEqual([
    { amount: "49000000", error: "UTxO Fully Depleted" },
  ]);
  expect(BigInt(feasibleEstimate.fee) + BigInt(changeMinimum)).toBeGreaterThan(
    1000000n
  );
  expect(BigInt(feasibleEstimate.total)).toBeLessThan(
    balance.utxo.available.coins
  );
  expect(changeMinimum).toBe("969750");
  expect(BigInt(max)).toBeLessThan(balance.utxo.available.coins);
  await expect(
    f.root.cardanoService.getMaxSpendableAda({
      sender: f.to,
      chainId: "cardano-preprod",
    })
  ).rejects.toThrow("chain mismatch");
  expect(http.posts).toEqual([]);
});

test("maxADA source refinement subtracts fee/token minimum, retries insufficient only and rejects changed owner", async () => {
  const f = await draftFixture();
  const service = f.root.cardanoService;
  const balance = jest
    .spyOn(f.manager, "getBalance")
    .mockResolvedValue({ utxo: { available: { coins: 20000000n } } });
  const estimates = jest
    .spyOn(service, "estimateSendAda")
    .mockResolvedValueOnce({
      fee: "200000",
      total: "19200000",
      minAdaForTokens: "1500000",
    })
    .mockRejectedValueOnce(new Error("UTxO Balance Insufficient"))
    .mockResolvedValueOnce({
      fee: "200000",
      total: "17500000",
      minAdaForTokens: "1500000",
    });
  expect(
    await service.getMaxSpendableAda({
      sender: f.to,
      chainId: "cardano-preview",
    })
  ).toBe("17300000");
  expect(estimates.mock.calls.map((c) => c[0].amount)).toEqual([
    "19000000",
    "18300000",
    "17300000",
  ]);
  estimates.mockReset().mockRejectedValue(new Error("provider offline"));
  await expect(
    service.getMaxSpendableAda({ sender: f.to, chainId: "cardano-preview" })
  ).rejects.toThrow("provider offline");
  estimates.mockReset().mockImplementation(async () => {
    await f.send(new LockKeyRingMsg());
    return { fee: "200000", total: "19200000", minAdaForTokens: "0" };
  });
  await expect(
    service.getMaxSpendableAda({ sender: f.to, chainId: "cardano-preview" })
  ).rejects.toThrow();
  estimates.mockRestore();
  balance.mockRestore();
  expect(http.posts).toEqual([]);
});

test.each(["set", "clear", "endpoint"])(
  "queued actual approved transaction refuses after %s configuration route",
  async (mutation) => {
    const {
      SetBlockfrostCredentialsMsg,
      ClearBlockfrostCredentialsMsg,
    } = require("@keplr-wallet/background");
    const f = await confirmationFixture(),
      store = f.stores.get("cardano.outgoing.v1"),
      gate = deferred(),
      entered = deferred(),
      original = store.set.bind(store);
    const write = jest
      .spyOn(store, "set")
      .mockImplementation(async (key, value) => {
        await original(key, value);
        if (key.startsWith("intent/")) {
          entered.resolve();
          await gate.promise;
        }
      });
    try {
      const confirming = f.send(f.message),
        refused = expect(confirming).rejects.toThrow();
      await entered.promise;
      if (mutation === "set")
        await f.send(
          new SetBlockfrostCredentialsMsg(
            "cardano-preview",
            "preview",
            true,
            "public-queued-key",
            true
          )
        );
      if (mutation === "clear")
        await f.send(
          new ClearBlockfrostCredentialsMsg("cardano-preview", "preview")
        );
      if (mutation === "endpoint")
        await f.root.chainsService.setEndpoint("cardano-preview", {
          rest: "https://queued-provider.invalid/api/v0",
        });
      gate.resolve();
      await refused;
      expect(http.posts).toEqual([]);
      expect(f.manager.isDisposed()).toBe(true);
    } finally {
      gate.resolve();
      write.mockRestore();
    }
  }
);

const {
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  SelectSelectedChainMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
} = require("@keplr-wallet/background");

async function waitPending(f) {
  for (
    let i = 0;
    i < 100 && !f.root.cardanoService.isIdentityTransitionPending;
    i++
  )
    await Promise.resolve();
  expect(f.root.cardanoService.isIdentityTransitionPending).toBe(true);
}

test("actual root context reads stable wrong-network Cosmos and rejects locked/missing sender", async () => {
  const f = await unlocked(7);
  await f.send(new SelectSelectedChainMsg("cosmoshub-4"));
  const context = await f.send(new GetSignSwitchContextMsg());
  expect(context.selection.chainId).toBe("cosmoshub-4");
  expect(context.owner).toEqual({
    bootId: f.root.cardanoService.bootId,
    vaultId: f.id,
    accountIndex: 7,
    identityRevision: f.root.keyRingService.identityRevision,
    vaultSessionEpoch: f.root.vaultService.vaultSessionEpoch,
  });
  await f.send(new LockKeyRingMsg());
  await expect(f.send(new GetSignSwitchContextMsg())).rejects.toThrow();
});

test.each([false, true])(
  "real identity pending and %s failed completion invalidate pre-begin stamp",
  async (fail) => {
    const f = await unlocked();
    const before = await f.send(new GetSignSwitchContextMsg());
    const held = deferred(),
      entered = deferred();
    const original = f.root.vaultService.updatePersistenceSections.bind(
      f.root.vaultService
    );
    const spy = jest
      .spyOn(f.root.vaultService, "updatePersistenceSections")
      .mockImplementation(async (...args) => {
        entered.resolve();
        await held.promise;
        if (fail) throw Error("public identity persistence fault");
        return original(...args);
      });
    const transition = f.root.keyRingService.selectKeyRing(f.id);
    const outcome = transition.then(
      () => "committed",
      () => "failed"
    );
    await entered.promise;
    await waitPending(f);
    await expect(f.send(new GetSignSwitchContextMsg())).rejects.toThrow();
    const writes = jest.spyOn(f.stores.get("chains-v2"), "set");
    const selecting = f.send(
      new SelectSelectedChainIfCurrentMsg(
        "cardano-preprod",
        before.selection,
        before.owner
      )
    );
    const rejected = selecting.then(
      () => false,
      () => true
    );
    expect(writes).not.toHaveBeenCalled();
    held.resolve();
    expect(await outcome).toBe(fail ? "failed" : "committed");
    expect(await rejected).toBe(true);
    spy.mockRestore();
    expect(f.root.cardanoService.isIdentityTransitionPending).toBe(false);
    await expect(
      f.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preprod",
          before.selection,
          before.owner
        )
      )
    ).rejects.toThrow();
    const fresh = await f.send(new GetSignSwitchContextMsg());
    expect(fresh.owner.identityRevision).toBeGreaterThan(
      before.owner.identityRevision
    );
    expect(
      (
        await f.send(
          new SelectSelectedChainIfCurrentMsg(
            "cardano-preprod",
            fresh.selection,
            fresh.owner
          )
        )
      ).status
    ).toBe("selected");
  }
);

test("real identity begin during held target registry rejects before authority write", async () => {
  const f = await unlocked();
  const context = await f.send(new GetSignSwitchContextMsg());
  const registry = f.root.chainsService.networkAuthority.deps.registry;
  const original = registry.findCanonicalChainId;
  const entered = deferred(),
    held = deferred();
  const spy = jest
    .spyOn(registry, "findCanonicalChainId")
    .mockImplementation(async (id) => {
      if (id === "cardano-preprod") {
        entered.resolve();
        await held.promise;
      }
      return original(id);
    });
  const writes = jest.spyOn(f.stores.get("chains-v2"), "set");
  const selecting = f.send(
    new SelectSelectedChainIfCurrentMsg(
      "cardano-preprod",
      context.selection,
      context.owner
    )
  );
  const result = selecting.then(
    () => "unexpected",
    () => "rejected"
  );
  await entered.promise;
  const transition = f.root.keyRingService.selectKeyRing(f.id);
  await waitPending(f);
  held.resolve();
  expect(await result).toBe("rejected");
  expect(writes).not.toHaveBeenCalled();
  spy.mockRestore();
  await transition;
});

test("held actual authority storage then lock reports committed revoked ACK", async () => {
  const f = await unlocked();
  const context = await f.send(new GetSignSwitchContextMsg());
  const store = f.stores.get("chains-v2"),
    original = store.set.bind(store);
  const entered = deferred(),
    held = deferred();
  const spy = jest
    .spyOn(store, "set")
    .mockImplementation(async (key, value) => {
      if (
        key === "network_authority_snapshot" &&
        value.chainId === "cardano-preprod"
      ) {
        entered.resolve();
        await held.promise;
      }
      return original(key, value);
    });
  const selecting = f.send(
    new SelectSelectedChainIfCurrentMsg(
      "cardano-preprod",
      context.selection,
      context.owner
    )
  );
  await entered.promise;
  await f.send(new LockKeyRingMsg());
  held.resolve();
  const ack = await selecting;
  expect(ack.status).toBe("selected_context_revoked");
  expect(ack.selection.chainId).toBe("cardano-preprod");
  expect((await f.root.chainsService.getNetworkProjection()).selection).toEqual(
    ack.selection
  );
  expect(http.posts).toEqual([]);
  spy.mockRestore();
});

test("same-owner NEW draft ticket fresh reads and actual SDK account7 single sign/submit", async () => {
  await http.cleanup();
  http = installHttp({ acceptSubmit: true });
  const f = await draftFixture("2000000", 7);
  const context = await f.send(new GetSignSwitchContextMsg());
  await f.send(
    new IssueSignSwitchTicketMsg(f.draft.draftId, "cardano-preview")
  );
  for (let i = 0; i < 2; i++) {
    expect(await f.send(new GetSignSwitchContextMsg())).toEqual(context);
    expect(
      await f.send(
        new GetSignSwitchTicketValidMsg(f.draft.draftId, "cardano-preview")
      )
    ).toEqual({ valid: true });
  }
  const approval = await f.send(
    new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
  );
  const { ConfirmSendAdaTxDraftMsg } = require("@keplr-wallet/background");
  const { password } = require("./cardano-transaction-fixture.cjs");
  const message = new ConfirmSendAdaTxDraftMsg(
    approval.approvalId,
    approval.summaryHash,
    approval.payloadHash,
    password,
    "cardano-preview"
  );
  const outcomes = await Promise.allSettled([f.send(message), f.send(message)]);
  expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(http.posts).toEqual(["tx/submit"]);
  const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
    http.calls.find((c) => c.cbor).cbor,
    approval,
    7
  );
  expect(outcomes.find((r) => r.status === "fulfilled").value.txId).toBe(
    oracle.txId
  );
  await f.send(new ClearSignSwitchTicketMsg(f.draft.draftId));
});

test("owned real draft compensation to Cosmos; network switch-back cannot revive old draft", async () => {
  const f = await draftFixture();
  const context = await f.send(new GetSignSwitchContextMsg());
  await f.send(
    new IssueSignSwitchTicketMsg(f.draft.draftId, "cardano-preview")
  );
  const result = await f.send(
    new SelectSelectedChainIfCurrentMsg(
      "cosmoshub-4",
      context.selection,
      context.owner,
      "compensate",
      {
        draftId: f.draft.draftId,
        chainId: "cardano-preview",
        authorityRevision: context.selection.revision,
      }
    )
  );
  expect(result.status).toBe("selected");
  await f.send(new ClearSignSwitchTicketMsg(f.draft.draftId));
  await f.send(new SelectSelectedChainMsg("cardano-preview"));
  await expect(
    f.send(
      new RequestSendAdaTxDraftApprovalMsg(f.draft.draftId, "cardano-preview")
    )
  ).rejects.toThrow();
  const next = await f.send(
    new BuildSendAdaTxDraftMsg(f.to, "2000000", undefined, "cardano-preview")
  );
  expect(next.draftId).not.toBe(f.draft.draftId);
});

test("actual owner transition during context projection read rejects mixed stamp", async () => {
  const f = await unlocked();
  const original = f.root.chainsService.getNetworkProjection.bind(
    f.root.chainsService
  );
  const entered = deferred(),
    held = deferred();
  const spy = jest
    .spyOn(f.root.chainsService, "getNetworkProjection")
    .mockImplementationOnce(async () => {
      const projection = await original();
      entered.resolve();
      await held.promise;
      return projection;
    });
  const read = f.send(new GetSignSwitchContextMsg());
  const rejected = read.then(
    () => false,
    () => true
  );
  await entered.promise;
  await f.root.keyRingService.selectKeyRing(f.id);
  held.resolve();
  expect(await rejected).toBe(true);
  spy.mockRestore();
});

test("real lock/unlock ABA and restarted root reject old concurrency stamp", async () => {
  const f = await unlocked();
  const before = await f.send(new GetSignSwitchContextMsg());
  const { UnlockKeyRingMsg } = require("@keplr-wallet/background");
  const { password, setup } = require("./cardano-transaction-fixture.cjs");
  await f.send(new LockKeyRingMsg());
  await f.send(new UnlockKeyRingMsg(password));
  const writes = jest.spyOn(f.stores.get("chains-v2"), "set");
  await expect(
    f.send(
      new SelectSelectedChainIfCurrentMsg(
        "cardano-preprod",
        before.selection,
        before.owner
      )
    )
  ).rejects.toThrow();
  expect(writes).not.toHaveBeenCalled();
  writes.mockRestore();
  const latest = await f.send(new GetSignSwitchContextMsg());
  const restart = await setup({ sharedStores: f.stores });
  await restart.ready;
  await restart.send(new UnlockKeyRingMsg(password));
  const restarted = await restart.send(new GetSignSwitchContextMsg());
  expect(restarted.owner.bootId).not.toBe(latest.owner.bootId);
  const restartWrites = jest.spyOn(restart.stores.get("chains-v2"), "set");
  await expect(
    restart.send(
      new SelectSelectedChainIfCurrentMsg(
        "cardano-preprod",
        latest.selection,
        latest.owner
      )
    )
  ).rejects.toThrow();
  expect(restartWrites).not.toHaveBeenCalled();
});

test("missing actual persisted selected ID never authorizes KeyRing fallback", async () => {
  const f = await unlocked();
  await f.root.vaultService.updatePersistenceSections((previous) => ({
    ...previous,
    selectedVaultId: null,
  }));
  expect(f.root.keyRingService.selectedVaultId).toBe(f.id);
  await expect(f.send(new GetSignSwitchContextMsg())).rejects.toThrow();
});
