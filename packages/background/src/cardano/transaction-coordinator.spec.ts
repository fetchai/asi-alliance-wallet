jest.mock("@keplr-wallet/cardano", () => ({
  CARDANO_SEND_CONFLICT_PENDING_MESSAGE: "pending",
}));
import { webcrypto } from "crypto";
import { CardanoTransactionCoordinator } from "./transaction-coordinator";
import { ConfirmSendAdaTxDraftMsg } from "./messages";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
});

const owner = {
  bootId: "public",
  vaultId: "A",
  accountIndex: 0,
  fullChainId: "cardano-preview",
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  runtimeGeneration: 1,
  configGeneration: 1,
};
test("fabricated UI hashes cannot issue signing or dispatch authority", async () => {
  const password = jest.fn(async () => true);
  const coordinator = new CardanoTransactionCoordinator(
    {
      ensureReady: async () => undefined,
      getOwner: () => owner,
      getManager: () => undefined,
    },
    undefined,
    password
  );
  await expect(
    coordinator.confirm({
      approvalId: "00".repeat(16),
      expectedSummaryHash: "01".repeat(32),
      expectedPayloadHash: "02".repeat(32),
      password: "public",
      chainId: "cardano-preview",
    })
  ).rejects.toThrow("approval unavailable");
  expect(password).not.toHaveBeenCalled();
  const verifiers = coordinator.verifiersFor(owner);
  expect(Object.isFrozen(verifiers)).toBe(true);
  expect(() =>
    verifiers.consumeSigning({
      bodyCbor: "00",
      bodyHash: "01".repeat(32),
      contextJson: "{}",
      optionsJson: "{}",
    })
  ).toThrow("authorization required");
  expect(() => verifiers.claimSubmission("00")).toThrow(
    "authorization required"
  );
  expect(
    Object.keys(coordinator).some((key) => /permit|password/i.test(key))
  ).toBe(false);
});
test("confirmation message requires explicit password and remains internal", () => {
  const message = new ConfirmSendAdaTxDraftMsg(
    "00".repeat(16),
    "01".repeat(32),
    "02".repeat(32),
    "",
    "cardano-preview"
  );
  expect(() => message.validateBasic()).toThrow();
  expect(message.approveExternal()).toBe(false);
});

test.each(["missing", "mismatch", "read-error", "committed-set-error"])(
  "%s recovered prepare failure retains pending exclusion across coordinator reconstruction",
  async (fault) => {
    const { CardanoOutgoingJournal } = await import("./outgoing-journal");
    const { computeDraftSummaryHash } = await import("./draft-summary-hash");
    const { Hash } = await import("@keplr-wallet/crypto");
    const values = new Map<string, any>();
    let armed = true;
    let wrote = false;
    const store = {
      prefix: () => "ack-unit",
      listKeys: async () => [...values.keys()],
      get: async (key: string) => {
        const value = values.get(key);
        if (armed && wrote && key.startsWith("intent/")) {
          armed = false;
          if (fault === "read-error") throw new Error("one-shot read fault");
          if (fault === "missing") return undefined;
          if (fault === "mismatch") return { ...value, txId: "00".repeat(32) };
        }
        return value;
      },
      set: async (key: string, value: any) => {
        values.set(key, JSON.parse(JSON.stringify(value)));
        if (key.startsWith("intent/")) {
          wrote = true;
          if (armed && fault === "committed-set-error") {
            armed = false;
            throw new Error("committed set acknowledgement fault");
          }
        }
      },
    };
    const journal = new CardanoOutgoingJournal(store);
    const snapshot = {
      bodyCbor: "00",
      bodyHash: "02".repeat(32),
      contextJson: "{}",
      optionsJson: "{}",
    };
    const manager: any = {
      getWallet: () => ({ transactions: { outgoing: {} } }),
      inspectSendSigningSnapshot: async () => snapshot,
      validateSendSignedTransaction: async () => ({
        cbor: "00",
        txId: snapshot.bodyHash,
      }),
      submitTx: jest.fn(),
      buildSendAdaTxDraftOutcome: jest.fn(),
    };
    const host = {
      getOwner: () => owner,
      getManager: () => manager,
      ensureReady: async () => undefined,
    };
    const coordinator = new CardanoTransactionCoordinator(
      host,
      journal,
      async () => true
    );
    const verifiers = coordinator.verifiersFor(owner);
    const publicDraft: any = {
      kind: "draft",
      draftId: "01".repeat(16),
      createdAt: Date.now(),
      expiresAt: Date.now() + 600000,
      bodyHash: snapshot.bodyHash,
      payloadHash: "03".repeat(32),
      summaryHash: "",
      summary: {
        to: "public",
        amount: "1",
        fee: "1",
        total: "2",
        minAdaForTokens: "0",
        chainId: owner.fullChainId,
        networkId: owner.fullChainId,
        selectedAccountAddress: "public-A",
      },
      owner: { vaultId: "A", accountIndex: 0, fullChainId: owner.fullChainId },
    };
    publicDraft.summaryHash = computeDraftSummaryHash(publicDraft.summary);
    const approvalId = "04".repeat(16);
    (coordinator as any).drafts.set(publicDraft.draftId, {
      owner,
      manager,
      publicDraft,
      tx: {
        sign: async () => {
          verifiers.consumeSigning(snapshot);
          return { cbor: "00" };
        },
      },
      bodyCbor: snapshot.bodyCbor,
      signingSnapshot: snapshot,
      approvalId,
      bindingHash: Buffer.from(
        Hash.sha256(Buffer.from(JSON.stringify(publicDraft)))
      ).toString("hex"),
    });
    (coordinator as any).approvals.set(approvalId, publicDraft.draftId);
    await expect(
      coordinator.confirm({
        approvalId,
        expectedSummaryHash: publicDraft.summaryHash,
        expectedPayloadHash: publicDraft.payloadHash,
        password: "public",
        chainId: owner.fullChainId,
      })
    ).rejects.toThrow(
      /Invalid outgoing journal value|acknowledgement mismatch|one-shot read fault|committed set acknowledgement fault/
    );
    const records = await journal.scan();
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("pending_unknown");
    expect(records[0].outcomes).toEqual([]);
    for (const current of [
      coordinator,
      new CardanoTransactionCoordinator(
        host,
        new CardanoOutgoingJournal(store)
      ),
    ]) {
      expect(await current.hasOutgoing(owner.fullChainId)).toBe(true);
      await expect(
        current.build({ to: "public", amount: "1", chainId: owner.fullChainId })
      ).rejects.toThrow("pending");
    }
    expect(manager.buildSendAdaTxDraftOutcome).not.toHaveBeenCalled();
    expect(manager.submitTx).not.toHaveBeenCalled();
  }
);
