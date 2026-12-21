import { createRequire } from "module";
import path from "path";
import { CardanoOutgoingJournal } from "./outgoing-journal";
const publicRequire = createRequire(
  path.resolve(__dirname, "../../../fetch-extension/package.json")
);
const api: typeof import("../index") = publicRequire(
  "@keplr-wallet/background"
);
const fixtures = publicRequire(
  path.resolve(__dirname, "../../test/cardano-transaction-fixture.cjs")
);
let http: ReturnType<typeof fixtures.installHttp>;
beforeEach(() => {
  http = fixtures.installHttp();
});
afterEach(async () => {
  await http.cleanup();
  // Drain late results from the intentionally interrupted initialization.
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(http.posts.length).toBeLessThanOrEqual(1);
});
const address =
  "addr_test1qqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden77z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rqqpavzj";
async function receipt(f: any) {
  const intent = {
    schema: 1 as const,
    operationId: "01".repeat(16),
    txId: "02".repeat(32),
    owner: { vaultId: f.id, accountIndex: 0, fullChainId: "cardano-preview" },
    summary: {
      to: address,
      amount: "1234567",
      fee: "123",
      total: "1234690",
      minAdaForTokens: "",
      chainId: "cardano-preview",
      networkId: "cardano-preview",
      selectedAccountAddress: address,
    },
    bodyHash: "02".repeat(32),
    payloadHash: "03".repeat(32),
    summaryHash: "04".repeat(32),
    createdAt: 1,
    phase: "prepared" as const,
  };
  const journal = new CardanoOutgoingJournal(
    f.stores.get("cardano.outgoing.v1")
  );
  await journal.prepare(intent);
  await journal.outcome(intent, "unknown", 2);
  return intent;
}
test("ROOT-HISTORY01 detached captured receipt survives restart and lock keeps history private", async () => {
  const f = await fixtures.unlocked();
  const intent = await receipt(f);
  expect(f.root.cardanoService.getManager()).toBeUndefined();
  const read = await f.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(read).toMatchObject({
    state: "stale",
    isSettled: false,
    items: [{ id: intent.txId, amount: "1234567", status: "unknown" }],
  });
  expect(JSON.parse(JSON.stringify(read))).toEqual(read);
  f.root.dispose();
  f.root.phishingListService.stop();
  f.router.unlisten();
  const restarted = await fixtures.setup({ sharedStores: f.stores });
  await restarted.ready;
  await restarted.send(new api.UnlockKeyRingMsg(fixtures.password));
  const again = await restarted.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(again.items[0].id).toBe(intent.txId);
  await restarted.send(new api.LockKeyRingMsg());
  await expect(
    restarted.send(new api.GetCardanoTxHistoryMsg("cardano-preview", false))
  ).rejects.toThrow();
}, 30000);
test("ROOT-HISTORY02 production provider success establishes empty_valid and rejects caller chain override", async () => {
  const f = await fixtures.unlocked();
  const read = await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  expect(read).toMatchObject({
    state: "empty_valid",
    isSettled: true,
    items: [],
    mightHaveMore: false,
  });
  expect(http.calls.some((c: any) => c.path.includes("transactions"))).toBe(
    true
  );
  await expect(
    f.send(new api.GetCardanoTxHistoryMsg("cardano-preprod"))
  ).rejects.toThrow();
  expect(http.unknown).toEqual([]);
}, 30000);
test("ROOT-HISTORY03 lock during real SDK initialization rejects stale history and exits naturally", async () => {
  const f = await fixtures.unlocked();
  const gate = http.pauseAt("genesis");
  const pending = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  const observed = pending.then(
    () => "published",
    () => "rejected"
  );
  await gate.entered;
  await f.send(new api.LockKeyRingMsg());
  gate.release();
  expect(await observed).toBe("rejected");
});

test("ROOT-HISTORY04 hidden history reads durable receipts without tracked lookup on attached manager", async () => {
  const f = await fixtures.unlocked();
  await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  const intent = await receipt(f);
  const provider = f.root.cardanoService.getManager().getChainHistoryProvider();
  const lookup = jest.spyOn(provider, "transactionsByHashes");
  const hidden = await f.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(hidden.items[0].id).toBe(intent.txId);
  expect(hidden.isSettled).toBe(false);
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockRestore();
});

test("C4 hidden loadMore real router does not start manager or provider; visible resume works", async () => {
  const f = await fixtures.unlocked();
  const before = http.calls.length;
  const hidden = await f.send(
    new api.LoadMoreCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(hidden).toMatchObject({ state: "stale", isSettled: false });
  expect(f.root.cardanoService.getManager()).toBeUndefined();
  expect(
    http.calls.slice(before).filter((c: any) => c.path.includes("transactions"))
  ).toEqual([]);
  expect(
    await f.send(new api.LoadMoreCardanoTxHistoryMsg("cardano-preview", true))
  ).toMatchObject({ state: "empty_valid", isSettled: true });
});
test("C2 actual HTTP first page stall releases read for retry and fences late result", async () => {
  const f = await fixtures.unlocked();
  await f.send(new api.GetCardanoFinancialSnapshotMsg("cardano-preview"));
  const addresses = await f.root.cardanoService.getManager().getAddresses();
  const gate = http.pauseAt(
    "addresses/" + addresses[0].address + "/transactions"
  );
  const pending = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  await gate.entered;
  const timeout = await pending;
  expect(timeout).toMatchObject({
    state: "provider_unavailable",
    isSettled: false,
  });
  expect(timeout.error).toContain("timed out");
  const retry = await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  expect(retry).toMatchObject({ state: "empty_valid", isSettled: true });
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(
    await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview", false))
  ).toMatchObject({ state: "stale", items: [] });
}, 30000);
test("C1 actual HTTP hydrated missing-input transaction is degraded; C2 loadMore HTTP stall permits visible retry", async () => {
  const f = await fixtures.unlocked();
  await f.send(new api.GetCardanoFinancialSnapshotMsg("cardano-preview"));
  http.setHistory(20, true);
  const first = await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
  expect(first).toMatchObject({
    state: "ready_with_data",
    isSettled: true,
    mightHaveMore: true,
    hasDegradedItems: true,
  });
  expect(first.items).toHaveLength(20);
  expect(first.items[0].amount).toBeUndefined();
  expect(first.items[0].assets).toBeUndefined();
  const addresses = await f.root.cardanoService.getManager().getAddresses();
  const gate = http.pauseAt(
    "addresses/" + addresses[0].address + "/transactions",
    (url: any) => url.searchParams.has("to") && !url.searchParams.has("from")
  );
  const pending = f.send(
    new api.LoadMoreCardanoTxHistoryMsg("cardano-preview", true)
  );
  await gate.entered;
  expect(await pending).toMatchObject({
    state: "provider_unavailable",
    isSettled: false,
    hasDegradedItems: true,
  });
  const retry = await f.send(
    new api.LoadMoreCardanoTxHistoryMsg("cardano-preview", true)
  );
  expect(retry.isSettled).toBe(true);
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(http.posts.length).toBeLessThanOrEqual(1);
}, 30000);
test("C2 actual reconciliation HTTP stall is bounded and retry keeps same SDK manager", async () => {
  const f = await fixtures.unlocked();
  await f.send(new api.GetCardanoFinancialSnapshotMsg("cardano-preview"));
  const intent = await receipt(f),
    manager = f.root.cardanoService.getManager();
  const gate = http.pauseAt("txs/" + intent.txId);
  try {
    const first = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
    await gate.entered;
    expect(await first).toMatchObject({
      state: "provider_unavailable",
      isSettled: false,
      items: [{ id: intent.txId, status: "unknown" }],
    });
    const retry = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
    expect(f.root.cardanoService.getManager()).toBe(manager);
    gate.release();
    expect((await retry).isSettled).toBe(true);
  } finally {
    gate.release();
  }
}, 30000);

test("real approved distinct-recipient SDK topup, CSL fee/change/witness, restart detached no replay", async () => {
  await http.cleanup();
  http = fixtures.installHttp({
    acceptSubmit: true,
    nativeAsset: true,
    tokenMetadata: {
      name: "Public Native",
      ticker: "PN",
      decimals: 6,
      description: "public",
      url: "https://example.test",
      logo: "",
    },
  });
  const f = await fixtures.unlocked();
  await f.root.cardanoService.ensureReady();
  const manager = f.root.cardanoService.getManager();
  const own = (await manager.getAddresses())[0].address;
  const CSL = publicRequire("@emurgo/cardano-serialization-lib-nodejs");
  const to = CSL.EnterpriseAddress.new(
    0,
    CSL.StakeCredential.from_keyhash(
      CSL.Ed25519KeyHash.from_bytes(Buffer.alloc(28, 7))
    )
  )
    .to_address()
    .to_bech32();
  expect(to).not.toBe(own);
  const assetId = "ff".repeat(28) + "aa";
  const draft = await f.send(
    new api.BuildSendAdaTxDraftMsg(
      to,
      "0",
      "public topup regression",
      "cardano-preview",
      [{ assetId, amount: "3" }]
    )
  );
  const approval = await f.send(
    new api.RequestSendAdaTxDraftApprovalMsg(draft.draftId, "cardano-preview")
  );
  const receipt = await f.send(
    new api.ConfirmSendAdaTxDraftMsg(
      approval.approvalId,
      approval.summaryHash,
      approval.payloadHash,
      fixtures.password,
      "cardano-preview"
    )
  );
  const oracle = publicRequire(
    path.resolve(__dirname, "../../test/cardano-transaction-oracle.cjs")
  ).inspectSigned(http.calls.find((c: any) => c.cbor).cbor);
  expect(oracle.txId).toBe(receipt.txId);
  const expected = (
    BigInt(approval.summary.amount) + BigInt(approval.summary.minAdaForTokens)
  ).toString();
  expect(BigInt(approval.summary.minAdaForTokens)).toBeGreaterThan(BigInt(0));
  expect(oracle.body.fee().to_str()).toBe(approval.summary.fee);
  let coins = BigInt(0),
    recipientCount = 0,
    changeCount = 0;
  const outputs = oracle.body.outputs();
  for (let i = 0; i < outputs.len(); i++) {
    const output = outputs.get(i),
      amount = output.amount();
    coins += BigInt(amount.coin().to_str());
    if (output.address().to_bech32() === to) {
      recipientCount++;
      expect(amount.coin().to_str()).toBe(expected);
      expect(
        amount
          .multiasset()
          .get(CSL.ScriptHash.from_bytes(Buffer.from("ff".repeat(28), "hex")))
          .get(CSL.AssetName.new(Buffer.from("aa", "hex")))
          .to_str()
      ).toBe("3");
    } else {
      changeCount++;
      expect(output.address().to_bech32()).toBe(own);
    }
  }
  expect(recipientCount).toBe(1);
  expect(changeCount).toBeGreaterThan(0);
  expect(coins + BigInt(approval.summary.fee)).toBe(BigInt(50000000));
  const before = http.calls.length;
  const hidden = await f.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(http.calls).toHaveLength(before);
  expect(hidden.items.find((i: any) => i.id === receipt.txId)).toMatchObject({
    amount: expected,
    fee: approval.summary.fee,
    assets: [{ assetId, amount: "3" }],
  });
  const visible = await f.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview")
  );
  expect(
    visible.items.find((i: any) => i.id === receipt.txId).assets[0]
  ).toMatchObject({ displayName: "Public Native", decimals: 6, amount: "3" });
  f.root.dispose();
  f.root.phishingListService.stop();
  f.router.unlisten();
  const restarted = await fixtures.setup({ sharedStores: f.stores });
  await restarted.ready;
  await restarted.send(new api.UnlockKeyRingMsg(fixtures.password));
  expect(restarted.root.cardanoService.getManager()).toBeUndefined();
  const detachedBefore = http.calls.length;
  const again = await restarted.send(
    new api.GetCardanoTxHistoryMsg("cardano-preview", false)
  );
  expect(http.calls).toHaveLength(detachedBefore);
  expect(again.items.find((i: any) => i.id === receipt.txId)).toMatchObject({
    amount: expected,
    fee: approval.summary.fee,
    assets: [{ assetId, amount: "3" }],
  });
  expect(restarted.root.cardanoService.getManager()).toBeUndefined();
  expect(http.posts).toEqual(["tx/submit"]);
});

test.each(["lock-session", "account-ABA", "config"])(
  "root delayed public SDK stream fenced by %s without persist",
  async (mode) => {
    const f = await fixtures.unlocked();
    await f.root.cardanoService.ensureReady();
    await receipt(f);
    const wallet = f.root.cardanoService.getManager().getWallet();
    const source = wallet.assetInfo$;
    const { defer, firstValueFrom, take } = publicRequire("rxjs");
    let entered!: () => void, release!: () => void;
    const entry = new Promise<void>((r) => {
      entered = r;
    });
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let subscriptions = 0;
    // Controlled delay of the public stream, retaining the actual SDK producer.
    wallet.assetInfo$ = defer(async () => {
      subscriptions++;
      entered();
      await gate;
      return firstValueFrom(source.pipe(take(1)));
    });
    const beforeCalls = http.calls.length;
    await f.send(new api.GetCardanoTxHistoryMsg("cardano-preview", false));
    expect(subscriptions).toBe(0);
    expect(http.calls).toHaveLength(beforeCalls);
    const persist = jest.spyOn(f.stores.get("cardano.history.v4"), "set");
    const pending = f.send(new api.GetCardanoTxHistoryMsg("cardano-preview"));
    const outcome = pending.then(
      () => "published",
      () => "revoked"
    );
    await entry;
    try {
      if (mode === "lock-session") {
        await f.send(new api.LockKeyRingMsg());
        await f.send(new api.UnlockKeyRingMsg(fixtures.password));
      } else if (mode === "account-ABA") {
        const created = await f.send(
          new api.NewMnemonicKeyMsg(
            "abandon ".repeat(23) + "art",
            { account: 1, change: 0, addressIndex: 0 },
            "public B account1",
            fixtures.password
          )
        );
        expect(created.vaultId).not.toBe(f.id);
        await f.send(new api.SelectKeyRingMsg(f.id));
      } else {
        await f.send(
          new api.SetChainEndpointsMsg(
            "cardano-preview",
            "https://provider.invalid/changed",
            undefined,
            undefined
          )
        );
      }
      release();
      expect(await outcome).toBe("revoked");
      await new Promise((r) => setTimeout(r, 20));
      expect(persist).not.toHaveBeenCalled();
      expect(subscriptions).toBe(1);
    } finally {
      release();
      wallet.assetInfo$ = source;
      persist.mockRestore();
    }
  }
);
