jest.mock("@keplr-wallet/cardano", () => ({
  CARDANO_SEND_CONFLICT_PENDING_MESSAGE:
    "Another transaction is still pending. Please wait until your balance updates.",
}));
import { of } from "rxjs";
import { CardanoTransactionCoordinator } from "./transaction-coordinator";
import {
  CardanoOutgoingJournal,
  type OutgoingIntent,
} from "./outgoing-journal";
import { MemoryKVStore } from "@keplr-wallet/common";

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
function fixture(signed: unknown[] = [], inFlight: unknown[] = []) {
  const store = new MemoryKVStore("guard");
  const journal = new CardanoOutgoingJournal(store);
  const manager: any = {
    getWallet: () => ({
      transactions: {
        outgoing: { signed$: of(signed), inFlight$: of(inFlight) },
      },
    }),
    buildSendAdaTxDraftOutcome: jest.fn(),
  };
  const host = {
    getOwner: () => owner,
    getManager: () => manager,
    ensureReady: async () => undefined,
  };
  return {
    journal,
    manager,
    coordinator: new CardanoTransactionCoordinator(host, journal),
  };
}
const intent = (createdAt: number): OutgoingIntent => ({
  schema: 1,
  operationId: "01".repeat(16),
  txId: "02".repeat(32),
  owner: { vaultId: "A", accountIndex: 0, fullChainId: "cardano-preview" },
  summary: {
    to: "public",
    amount: "1",
    fee: "1",
    total: "2",
    minAdaForTokens: "",
    chainId: "cardano-preview",
    networkId: "cardano-preview",
    selectedAccountAddress: "public-A",
  },
  bodyHash: "02".repeat(32),
  payloadHash: "03".repeat(32),
  summaryHash: "04".repeat(32),
  createdAt,
  phase: "prepared",
});
test.each([0, 30000, 600001])(
  "durable intent blocks at age %i without expiry-based resend",
  async (age) => {
    const f = fixture();
    await f.journal.prepare(intent(Date.now() - age));
    expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(true);
    await expect(
      f.coordinator.build({
        to: "public",
        amount: "1",
        chainId: owner.fullChainId,
      })
    ).rejects.toThrow("Another transaction");
    expect(f.manager.buildSendAdaTxDraftOutcome).not.toHaveBeenCalled();
  }
);
test.each(["signed", "inFlight"])(
  "getHasOutgoingPendingSpend is true when %s$ is non-empty",
  async (kind) => {
    const f = fixture(
      kind === "signed" ? [{}] : [],
      kind === "inFlight" ? [{}] : []
    );
    expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(true);
  }
);
test("known predispatch rejection releases guard; ambiguous dispatch retains it", async () => {
  const f = fixture();
  const saved = await f.journal.prepare(intent(1));
  await f.journal.outcome(saved, "unknown");
  expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(true);
  await expect(
    f.journal.outcome(saved, "rejected_before_dispatch")
  ).rejects.toThrow("cannot be released");
  const clean = fixture();
  const before = await clean.journal.prepare(intent(1));
  await clean.journal.outcome(before, "rejected_before_dispatch");
  expect(await clean.coordinator.hasOutgoing(owner.fullChainId)).toBe(false);
});

test.each([0, 30000])(
  "fresh local transient guard age %i blocks before build with stable conflict",
  async (age) => {
    const f = fixture();
    const key = JSON.stringify([
      owner.vaultId,
      owner.accountIndex,
      owner.fullChainId,
    ]);
    (f.coordinator as any).locallyPendingSentTxs.set(
      key,
      new Map([["txhash", { createdAt: Date.now() - age }]])
    );
    expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(true);
    await expect(
      f.coordinator.build({
        to: "public",
        amount: "1",
        chainId: owner.fullChainId,
      })
    ).rejects.toThrow("Another transaction");
    expect(f.manager.buildSendAdaTxDraftOutcome).not.toHaveBeenCalled();
  }
);
test("stale local transient guard expires without mutating map; durable intent separately never expires", async () => {
  const f = fixture();
  const createdAt = Date.now() - 600000 - 2000;
  const key = JSON.stringify([
    owner.vaultId,
    owner.accountIndex,
    owner.fullChainId,
  ]);
  const markers = new Map([["txhash", { createdAt }]]);
  (f.coordinator as any).locallyPendingSentTxs.set(key, markers);
  expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(false);
  expect(markers.get("txhash")!.createdAt).toBe(createdAt);
  await f.journal.prepare(intent(createdAt));
  expect(await f.coordinator.hasOutgoing(owner.fullChainId)).toBe(true);
});
