import { CardanoSendAdapter } from "./send-adapter";
import {
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
  GetCardanoTxHistoryMsg,
} from "@keplr-wallet/background/build/cardano/messages";

const currency = {
  coinMinimalDenom: "lovelace",
  coinDenom: "ADA",
  coinDecimals: 6,
};
const owner = {
  vaultId: "public-A",
  accountIndex: 7,
  fullChainId: "cardano-preview",
};
const draft = () => ({
  kind: "draft",
  draftId: "a".repeat(32),
  bodyHash: "b".repeat(64),
  payloadHash: "c".repeat(64),
  summaryHash: "d".repeat(64),
  owner: { ...owner },
  summary: { fee: "170000", amount: "1234567" },
});
function fixture(override?: (msg: any) => any) {
  const calls: any[] = [];
  const requester = {
    sendMessage: jest.fn(async (_port: any, msg: any) => {
      calls.push(msg);
      const result = override?.(msg);
      if (result !== undefined) return result;
      if (msg instanceof BuildSendAdaTxDraftMsg) return draft();
      if (msg instanceof RequestSendAdaTxDraftApprovalMsg) {
        const { kind: _kind, ...d } = draft();
        return { ...d, approvalId: "e".repeat(32) };
      }
      if (msg instanceof ConfirmSendAdaTxDraftMsg)
        return {
          operationId: "f".repeat(32),
          txId: draft().bodyHash,
          owner: { ...owner },
          status: "accepted",
        };
    }),
  };
  const adapter = new CardanoSendAdapter(requester as any, "cardano-preview");
  return { adapter, requester, calls };
}
const passwordOptions = {
  cardano: { spendingPassword: "public-password" },
} as any;

test.each(["send", "simulateAndSend", "sendWithGasPrice"] as const)(
  "%s requests exact approval/password and publishes only captured owner receipt",
  async (method) => {
    const f = fixture();
    const events = {
      onBroadcasted: jest.fn(),
      onFulfill: jest.fn(),
      onBroadcastFailed: jest.fn(),
    };
    await f.adapter
      .makeSendTokenTx("1.234567", currency, " recipient ")!
      [method]({} as any, "memo", passwordOptions, events);
    expect(f.calls.map((m) => m.constructor)).toEqual([
      BuildSendAdaTxDraftMsg,
      RequestSendAdaTxDraftApprovalMsg,
      ConfirmSendAdaTxDraftMsg,
    ]);
    expect(f.calls[0]).toMatchObject({
      to: "recipient",
      amount: "1234567",
      memo: "memo",
      chainId: "cardano-preview",
    });
    expect(f.calls[2]).toMatchObject({
      approvalId: "e".repeat(32),
      expectedSummaryHash: draft().summaryHash,
      expectedPayloadHash: draft().payloadHash,
      password: "public-password",
      chainId: "cardano-preview",
    });
    expect(events.onFulfill).toHaveBeenCalledWith({ txHash: draft().bodyHash });
    expect(events.onBroadcastFailed).not.toHaveBeenCalled();
  }
);

test("missing password denies and discards, no confirmation or noPassword route", async () => {
  const f = fixture();
  const events = { onFulfill: jest.fn(), onBroadcastFailed: jest.fn() };
  await expect(
    f.adapter
      .makeSendTokenTx("1", currency, "recipient")!
      .send({} as any, undefined, undefined, events)
  ).rejects.toThrow("password required");
  expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
    false
  );
  expect(f.calls[f.calls.length - 1]).toMatchObject({
    draftId: draft().draftId,
    chainId: "cardano-preview",
  });
  expect(f.calls[f.calls.length - 1]).toBeInstanceOf(DiscardSendAdaTxDraftMsg);
  expect(events.onFulfill).not.toHaveBeenCalled();
  expect(events.onBroadcastFailed).toHaveBeenCalledTimes(1);
});

test.each([
  "approval-owner",
  "approval-account",
  "approval-chain",
  "approval-hash",
  "receipt-owner",
  "receipt-account",
  "receipt-chain",
  "receipt-unknown",
  "receipt-body",
])("%s mismatch refuses fulfillment", async (mismatch) => {
  const f = fixture((msg) => {
    if (msg instanceof RequestSendAdaTxDraftApprovalMsg) {
      const { kind: _kind, ...d } = draft();
      return {
        ...d,
        approvalId: "e".repeat(32),
        ...(mismatch === "approval-owner"
          ? { owner: { ...owner, vaultId: "B" } }
          : {}),
        ...(mismatch === "approval-account"
          ? { owner: { ...owner, accountIndex: 8 } }
          : {}),
        ...(mismatch === "approval-chain"
          ? { owner: { ...owner, fullChainId: "cardano-preprod" } }
          : {}),
        ...(mismatch === "approval-hash"
          ? { summaryHash: "0".repeat(64) }
          : {}),
      };
    }
    if (msg instanceof ConfirmSendAdaTxDraftMsg)
      return {
        txId: mismatch === "receipt-body" ? "0".repeat(64) : draft().bodyHash,
        owner: {
          ...owner,
          ...(mismatch === "receipt-owner" ? { vaultId: "B" } : {}),
          ...(mismatch === "receipt-account" ? { accountIndex: 8 } : {}),
          ...(mismatch === "receipt-chain"
            ? { fullChainId: "cardano-preprod" }
            : {}),
        },
        status: mismatch === "receipt-unknown" ? "unknown" : "accepted",
      };
  });
  const events = { onFulfill: jest.fn(), onBroadcasted: jest.fn() };
  await expect(
    f.adapter
      .makeSendTokenTx("1", currency, "recipient")!
      .send({} as any, undefined, passwordOptions, events)
  ).rejects.toThrow(/mismatch|unknown/);
  expect(events.onFulfill).not.toHaveBeenCalled();
  expect(events.onBroadcasted).not.toHaveBeenCalled();
  expect(f.calls[f.calls.length - 1]).toBeInstanceOf(DiscardSendAdaTxDraftMsg);
});

test("token decimals, simulation fee and cleanup preserve background-only contract", async () => {
  const f = fixture();
  const assetId = "ab".repeat(28) + "544f4b";
  const tx = f.adapter.makeSendTokenTx(
    "12.34",
    {
      ...currency,
      coinMinimalDenom: `cardanonative:${assetId}`,
      coinDecimals: 2,
    },
    "recipient"
  )!;
  expect(await tx.simulate()).toEqual({ gasUsed: 170000 });
  expect(f.calls[0]).toMatchObject({
    amount: "0",
    assets: [{ assetId, amount: "1234" }],
  });
  expect(f.calls[1]).toBeInstanceOf(DiscardSendAdaTxDraftMsg);
  expect(await tx.msgs()).toEqual({ aminoMsgs: [], protoMsgs: [] });
});

test("tiny positive ADA preserves minimum violation mapping and invalid/unsupported inputs refuse", async () => {
  const f = fixture((msg) =>
    msg instanceof BuildSendAdaTxDraftMsg
      ? {
          kind: "minimum_violation",
          minimumOutputLovelace: "1000000",
          coinMissingLovelace: "1000000",
        }
      : undefined
  );
  await expect(
    f.adapter.makeSendTokenTx("0.000001", currency, "recipient")!.simulate()
  ).rejects.toThrow(/1.*ADA/);
  expect(f.calls[0].amount).toBe("1");
  expect(f.calls).toHaveLength(1);
  expect(() => f.adapter.makeSendTokenTx("-1", currency, "recipient")).toThrow(
    "Invalid amount"
  );
  expect(
    f.adapter.makeSendTokenTx(
      "1",
      { ...currency, coinMinimalDenom: "erc20:abc" },
      "recipient"
    )
  ).toBeUndefined();
});

test("cleanup failure preserves primary failure", async () => {
  const f = fixture((msg) => {
    if (msg instanceof DiscardSendAdaTxDraftMsg)
      throw new Error("cleanup failed");
  });
  await expect(
    f.adapter.makeSendTokenTx("1", currency, "recipient")!.send({} as any)
  ).rejects.toThrow("password required");
});

test("prepared frozen draft is displayed and confirmed once without a rebuild", async () => {
  const f = fixture();
  const prepared = await f.adapter.prepare(
    "1.234567",
    currency,
    "addr_test_recipient",
    "review memo"
  );
  expect(Object.isFrozen(prepared)).toBe(true);
  expect(Object.isFrozen(prepared.summary)).toBe(true);
  const first = f.adapter.confirm(prepared, "public-password");
  const second = f.adapter.confirm(prepared, "public-password");
  expect(first).toBe(second);
  const receipt = await first;
  expect(receipt.txId).toBe(prepared.bodyHash);
  expect(
    f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg)
  ).toHaveLength(1);
  const confirm = f.calls.find((m) => m instanceof ConfirmSendAdaTxDraftMsg);
  expect(confirm!.expectedSummaryHash).toBe(prepared.summaryHash);
  expect(confirm!.expectedPayloadHash).toBe(prepared.payloadHash);
});
test("unknown receipt retains transaction id for status-only tracking", async () => {
  const f = fixture((msg) =>
    msg instanceof ConfirmSendAdaTxDraftMsg
      ? {
          operationId: "f".repeat(32),
          txId: draft().bodyHash,
          owner,
          status: "unknown",
        }
      : undefined
  );
  const prepared = await f.adapter.prepare(
    "1",
    currency,
    "addr_test_recipient"
  );
  expect(await f.adapter.confirm(prepared, "public-password")).toMatchObject({
    status: "unknown",
    txId: prepared.bodyHash,
  });
});
test("discarded and forged drafts cannot request approval", async () => {
  const f = fixture();
  const prepared = await f.adapter.prepare(
    "1",
    currency,
    "addr_test_recipient"
  );
  await f.adapter.discard(prepared);
  await expect(
    f.adapter.confirm(prepared, "public-password")
  ).rejects.toThrow();
  await expect(
    f.adapter.confirm({ ...prepared }, "public-password")
  ).rejects.toThrow();
  expect(
    f.calls.some((m) => m instanceof RequestSendAdaTxDraftApprovalMsg)
  ).toBe(false);
});
test("excessive precision cannot silently truncate base units", async () => {
  const f = fixture();
  await expect(
    f.adapter.prepare("1.2345678", currency, "addr_test_recipient")
  ).rejects.toThrow("precision");
  expect(f.calls).toHaveLength(0);
});

test("typed minimum metadata retains integer protocol amount without parsing display text", async () => {
  const f = fixture((msg) =>
    msg instanceof BuildSendAdaTxDraftMsg
      ? {
          kind: "minimum_violation",
          minimumOutputLovelace: "970000",
          coinMissingLovelace: "969999",
        }
      : undefined
  );
  const { CardanoMinimumOutputError } = await import("./send-adapter");
  try {
    await f.adapter.prepare("0.000001", currency, "recipient");
    throw Error("Expected minimum violation");
  } catch (error) {
    expect(error).toBeInstanceOf(CardanoMinimumOutputError);
    expect(
      (error as InstanceType<typeof CardanoMinimumOutputError>)
        .minimumOutputLovelace
    ).toBe("970000");
    expect(String(error)).toContain("0.97 ADA");
  }
  expect(
    f.calls.some((m) => m instanceof RequestSendAdaTxDraftApprovalMsg)
  ).toBe(false);
});

test.each(["pending_unknown", "unknown", "accepted", "confirmed"])(
  "%s authoritative captured receipt after confirmation response loss stays status-only",
  async (receiptStatus) => {
    const f = fixture((message) => {
      if (message instanceof ConfirmSendAdaTxDraftMsg)
        throw new Error("Public connection lost");
      if (message instanceof GetCardanoTxHistoryMsg)
        return {
          owner,
          items: [{ id: draft().bodyHash, status: "unknown", receiptStatus }],
        };
    });
    const captured = await f.adapter.prepare(
      "1",
      currency,
      "addr_test_recipient"
    );
    const pending = f.adapter.confirm(captured, "public-password");
    const outcome = await pending;
    expect(outcome).toEqual({
      txId: captured.bodyHash,
      owner,
      status: "unknown",
      recoveredFromHistory: true,
    });
    expect(outcome.operationId).toBeUndefined();
    expect(f.adapter.confirm(captured, "public-password")).toBe(pending);
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(
      f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(
      f.calls.filter((m) => m instanceof GetCardanoTxHistoryMsg)
    ).toHaveLength(1);
    expect(f.calls.some((m) => m instanceof DiscardSendAdaTxDraftMsg)).toBe(
      false
    );
  }
);

test.each(["owner", "body", "rejected", "unrecorded", "read-failed"])(
  "%s cannot fabricate unknown submission from a failed confirmation",
  async (kind) => {
    const f = fixture((message) => {
      if (message instanceof ConfirmSendAdaTxDraftMsg)
        throw new Error("Public primary failure");
      if (message instanceof GetCardanoTxHistoryMsg) {
        if (kind === "read-failed") throw new Error("Read unavailable");
        return {
          owner: kind === "owner" ? { ...owner, accountIndex: 0 } : owner,
          items: [
            {
              id: kind === "body" ? "0".repeat(64) : draft().bodyHash,
              status: "unknown",
              receiptStatus:
                kind === "rejected"
                  ? "rejected_before_dispatch"
                  : kind === "unrecorded"
                  ? undefined
                  : "unknown",
            },
          ],
        };
      }
    });
    const captured = await f.adapter.prepare(
      "1",
      currency,
      "addr_test_recipient"
    );
    await expect(
      f.adapter.confirm(captured, "public-password")
    ).rejects.toThrow("Public primary failure");
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(f.calls.some((m) => m instanceof DiscardSendAdaTxDraftMsg)).toBe(
      true
    );
  }
);

test("cancellation during authoritative read fences the late outcome", async () => {
  let release!: (value: unknown) => void;
  const f = fixture((message) => {
    if (message instanceof ConfirmSendAdaTxDraftMsg)
      throw new Error("Public primary failure");
    if (message instanceof GetCardanoTxHistoryMsg)
      return new Promise((resolve) => {
        release = resolve;
      });
  });
  const captured = await f.adapter.prepare(
    "1",
    currency,
    "addr_test_recipient"
  );
  const pending = f.adapter.confirm(captured, "public-password");
  for (let i = 0; i < 20 && !release; i++) await Promise.resolve();
  expect(release).toBeDefined();
  await f.adapter.discard(captured);
  release({
    owner,
    items: [
      { id: captured.bodyHash, status: "unknown", receiptStatus: "unknown" },
    ],
  });
  await expect(pending).rejects.toThrow("Public primary failure");
});
