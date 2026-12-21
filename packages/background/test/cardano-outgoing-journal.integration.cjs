const { firstValueFrom } = require("rxjs");
const { unlocked, installHttp } = require("./cardano-transaction-fixture.cjs");
const { CardanoOutgoingJournal } = require("../build/cardano/outgoing-journal");
const { LockKeyRingMsg } = require("@keplr-wallet/background");
let http;
beforeEach(() => {
  http = installHttp();
});
afterEach(async () => {
  expect(http.posts).toEqual([]);
  await http.cleanup();
});
async function fixture() {
  const f = await unlocked();
  await f.root.cardanoService.ensureReady();
  const manager = f.root.cardanoService.getManager();
  const addresses = await manager.getAddresses();
  await firstValueFrom(manager.getWallet().transactions.history$);
  const chain = "cardano-preview";
  const intent = {
    schema: 1,
    operationId: "01".repeat(16),
    txId: "02".repeat(32),
    owner: { vaultId: f.id, accountIndex: 0, fullChainId: chain },
    summary: {
      to: addresses[0].address,
      amount: "1",
      fee: "1",
      total: "2",
      minAdaForTokens: "",
      chainId: chain,
      networkId: chain,
      selectedAccountAddress: addresses[0].address,
    },
    bodyHash: "02".repeat(32),
    payloadHash: "03".repeat(32),
    summaryHash: "04".repeat(32),
    createdAt: 1,
    phase: "prepared",
  };
  const store = f.stores.get("cardano.outgoing.v1");
  expect(store).toBeDefined();
  // Seed a prior lifetime's durable non-secret receipt, never a live permit.
  await new CardanoOutgoingJournal(store).prepare(intent);
  return { ...f, manager, store, intent };
}
test("production root uses dedicated journal, blocks pending intent and status-only restart never replays", async () => {
  const f = await fixture();
  expect(
    await f.root.cardanoService.getHasOutgoingPendingSpend("cardano-preview")
  ).toBe(true);
  const rows = await new CardanoOutgoingJournal(f.store).scan();
  expect(rows[0].status).toBe("pending_unknown");
  const reconciled = await f.root.cardanoService.reconcileOutgoing();
  expect(reconciled[0].status).toBe("pending_unknown");
  expect(http.posts).toEqual([]);
});
test("captured-owner receipt survives lock and outcome-write faults without transport", async () => {
  const f = await fixture();
  const journal = new CardanoOutgoingJournal(f.store);
  await f.send(new LockKeyRingMsg());
  await journal.outcome(f.intent, "unknown", 2);
  expect((await journal.scan())[0].intent.owner.vaultId).toBe(f.id);
  const set = f.store.set;
  f.store.set = async () => {
    throw new Error("public outcome fault");
  };
  await expect(journal.outcome(f.intent, "accepted", 3)).rejects.toThrow(
    "public outcome fault"
  );
  f.store.set = set;
  expect((await journal.scan())[0].status).toBe("unknown");
  await expect(journal.prepare(f.intent)).rejects.toThrow("already exists");
});
test("captured-owner reconcile invokes degraded projection and binds confirmation receipt", async () => {
  const f = await fixture();
  const provider = f.manager.getChainHistoryProvider();
  const original = provider.transactionsByHashes;
  // Only the on-chain lookup result is synthetic here; actual SDK input resolver
  // attempts the missing input and production reconcile/project/journal code run.
  provider.transactionsByHashes = async ({ ids }) => {
    if (ids.some((id) => id !== f.intent.txId))
      throw new Error("public missing input");
    return [
      {
        id: f.intent.txId,
        body: {
          inputs: [{ txId: "ab".repeat(32), index: 0 }],
          outputs: [
            {
              address: f.intent.summary.to,
              value: { coins: 100n, assets: new Map([["ff".repeat(28), 5n]]) },
            },
          ],
          fee: 10n,
        },
      },
    ];
  };
  try {
    const rows = await f.root.cardanoService.reconcileOutgoing();
    expect(rows[0].history).toMatchObject({
      isDegraded: true,
      direction: "unknown",
      amount: "0",
    });
    expect(rows[0].history.assets).toBeUndefined();
    expect((await new CardanoOutgoingJournal(f.store).scan())[0].status).toBe(
      "confirmed"
    );
  } finally {
    provider.transactionsByHashes = original;
  }
});

test.each(["missing", "mismatch", "read-error", "committed-set-error"])(
  "actual SDK/root %s prepare fault remains blocking after recovered read and reconstructed root",
  async (fault) => {
    const { setup, password } = require("./cardano-transaction-fixture.cjs");
    const { UnlockKeyRingMsg } = require("@keplr-wallet/background");
    const f = await unlocked();
    await f.root.cardanoService.ensureReady();
    const m = f.root.cardanoService.getManager();
    const to = (await m.getAddresses())[0].address;
    const draft = await f.root.cardanoService.buildSendAdaTxDraft({
      to,
      amount: "2000000",
      memo: "public ack fault",
      chainId: "cardano-preview",
    });
    const approval = await f.root.cardanoService.requestSendAdaTxDraftApproval(
      draft.draftId,
      "cardano-preview"
    );
    const store = f.stores.get("cardano.outgoing.v1"),
      get = store.get.bind(store),
      set = store.set.bind(store);
    let armed = true,
      wrote = false,
      signedCbor;
    const validate = m.validateSendSignedTransaction.bind(m);
    m.validateSendSignedTransaction = async (...args) => {
      const v = await validate(...args);
      signedCbor = v.cbor;
      return v;
    };
    store.get = async (key) => {
      const value = await get(key);
      if (armed && wrote && key.startsWith("intent/")) {
        armed = false;
        if (fault === "read-error")
          throw new Error("one-shot native-equivalent read fault");
        if (fault === "missing") return undefined;
        if (fault === "mismatch") return { ...value, txId: "00".repeat(32) };
      }
      return value;
    };
    store.set = async (key, value) => {
      await set(key, value);
      if (key.startsWith("intent/")) {
        wrote = true;
        if (armed && fault === "committed-set-error") {
          armed = false;
          throw new Error("committed set acknowledgement fault");
        }
      }
    };
    await expect(
      f.root.cardanoService.confirmSendAdaTxDraft({
        approvalId: approval.approvalId,
        expectedSummaryHash: approval.summaryHash,
        expectedPayloadHash: approval.payloadHash,
        password,
        chainId: "cardano-preview",
      })
    ).rejects.toThrow();
    store.get = get;
    store.set = set;
    m.validateSendSignedTransaction = validate;
    const oracle = require("./cardano-transaction-oracle.cjs").inspectSend(
      signedCbor,
      approval,
      0
    );
    const rows = await new CardanoOutgoingJournal(store).scan();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("pending_unknown");
    expect(rows[0].intent.txId).toBe(oracle.txId);
    expect(rows[0].outcomes).toEqual([]);
    expect(rows[0].intent.owner.vaultId).toBe(f.id);
    const assertBlocked = async (root) => {
      expect(
        await root.cardanoService.getHasOutgoingPendingSpend("cardano-preview")
      ).toBe(true);
      const build = jest.spyOn(
        root.cardanoService.getManager(),
        "buildSendAdaTxDraftOutcome"
      );
      await expect(
        root.cardanoService.buildSendAdaTxDraft({
          to,
          amount: "2000000",
          chainId: "cardano-preview",
        })
      ).rejects.toThrow("Another transaction");
      expect(build).not.toHaveBeenCalled();
      build.mockRestore();
    };
    await assertBlocked(f.root);
    const oldBoot = f.root.cardanoService.getOwner().bootId;
    await f.send(new LockKeyRingMsg());
    f.root.dispose();
    f.root.phishingListService.stop();
    f.router.unlisten();
    const reopened = await setup({ sharedStores: f.stores });
    await reopened.ready;
    await reopened.send(new UnlockKeyRingMsg(password));
    await reopened.root.cardanoService.ensureReady();
    await firstValueFrom(
      reopened.root.cardanoService.getManager().getWallet().transactions
        .history$
    );
    expect(reopened.root.cardanoService.getOwner().bootId).not.toBe(oldBoot);
    await assertBlocked(reopened.root);
    const reconciled = await reopened.root.cardanoService.reconcileOutgoing();
    expect(reconciled[0].intent.txId).toBe(oracle.txId);
    expect(reconciled[0].status).toBe("pending_unknown");
    expect(http.posts).toEqual([]);
    await reopened.send(new LockKeyRingMsg());
  }
);
