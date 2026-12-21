import { firstValueFrom, of } from "rxjs";
import { CardanoOutgoingJournal, OutgoingIntent } from "./outgoing-journal";
import { projectCapturedTransaction } from "./history-summary";
import {
  CardanoWalletManager,
  fingerprintCardanoTransactionBody,
  CARDANO_SEND_CONFLICT_PENDING_MESSAGE,
  CardanoTransactionVerifiers,
} from "@keplr-wallet/cardano";
import { Hash } from "@keplr-wallet/crypto";
import { Buffer } from "buffer/";
import type { CardanoRuntimeOwner } from "./runtime-supervisor";
import { computeDraftSummaryHash } from "./draft-summary-hash";
import type {
  BuildSendAdaTxDraftResult,
  SendAdaApproval,
  SendAdaDraft,
  SendAdaRequest,
  SendAdaSummary,
  ConfirmSendAdaRequest,
  SendAdaReceipt,
} from "./transaction-types";

const TTL = 10 * 60 * 1000;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const randomId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
const hash = (value: unknown): string =>
  Buffer.from(Hash.sha256(Buffer.from(JSON.stringify(value)))).toString("hex");

type Captured = {
  owner: Readonly<CardanoRuntimeOwner>;
  manager: CardanoWalletManager;
};
type DraftRecord = Captured & {
  publicDraft: SendAdaDraft;
  tx: {
    inspect(): Promise<{ body: unknown }>;
    sign(): Promise<{ cbor: string }>;
  };
  bodyCbor: string;
  signingSnapshot: Awaited<
    ReturnType<CardanoWalletManager["inspectSendSigningSnapshot"]>
  >;
  bindingHash: string;
  approvalId?: string;
};

/** Background-only approval, one-use signing and durable dispatch owner. */
export class CardanoTransactionCoordinator {
  private readonly drafts = new Map<string, DraftRecord>();
  private readonly approvals = new Map<string, string>();
  /** Advisory predispatch markers; durable intents below never expire by TTL. */
  private readonly locallyPendingSentTxs = new Map<
    string,
    Map<string, { createdAt: number }>
  >();
  readonly #signingPermits = new Map<
    string,
    {
      draft: DraftRecord;
      snapshot: Awaited<
        ReturnType<CardanoWalletManager["inspectSendSigningSnapshot"]>
      >;
    }
  >();
  readonly #submissionPermits = new Map<
    string,
    {
      draft: DraftRecord;
      intent: OutgoingIntent;
      dispatched: boolean;
    }
  >();
  readonly #reserved = new Set<string>();
  readonly #checkPassword: (password: string) => Promise<boolean>;
  constructor(
    private readonly host: {
      ensureReady(): Promise<void>;
      getOwner(): Readonly<CardanoRuntimeOwner>;
      getManager(): CardanoWalletManager | undefined;
    },
    private readonly journal?: CardanoOutgoingJournal,
    checkPassword: (password: string) => Promise<boolean> = async () => false
  ) {
    this.#checkPassword = checkPassword;
  }
  /** Verifier-only callbacks captured before the SDK binds the signer. */
  verifiersFor(
    owner: Readonly<CardanoRuntimeOwner>
  ): CardanoTransactionVerifiers {
    const captured = Object.freeze({ ...owner });
    const check = (draft: DraftRecord) => {
      if (JSON.stringify(draft.owner) !== JSON.stringify(captured))
        throw new Error("Cardano transaction owner revoked");
      this.assertDraft(draft, captured.fullChainId);
    };
    return Object.freeze({
      consumeSigning: (snapshot) => {
        const permit = this.#signingPermits.get(snapshot.bodyHash);
        if (!permit)
          throw new Error("Cardano transaction authorization required");
        check(permit.draft);
        if (JSON.stringify(snapshot) !== JSON.stringify(permit.snapshot))
          throw new Error("Cardano transaction signing context mismatch");
        this.#signingPermits.delete(snapshot.bodyHash);
      },
      claimSubmission: (signedTransaction) => {
        const permit = this.#submissionPermits.get(signedTransaction);
        if (!permit)
          throw new Error("Cardano transaction authorization required");
        check(permit.draft);
        this.#submissionPermits.delete(signedTransaction);
        let consumed = false;
        return Object.freeze({
          operationId: permit.intent.operationId,
          txId: permit.intent.txId,
          signedTransaction,
          owner: Object.freeze({ ...permit.intent.owner }),
          consumeDispatch: () => {
            if (consumed) throw new Error("Cardano dispatch ticket consumed");
            check(permit.draft);
            consumed = true;
            permit.dispatched = true;
          },
        });
      },
    });
  }
  async confirm(request: ConfirmSendAdaRequest): Promise<SendAdaReceipt> {
    const params = copy(request);
    const draftId = this.approvals.get(params.approvalId);
    const draft = draftId ? this.drafts.get(draftId) : undefined;
    if (!draft || draft.approvalId !== params.approvalId)
      throw new Error("Cardano approval unavailable");
    this.assertDraft(draft, params.chainId);
    if (
      params.expectedSummaryHash !== draft.publicDraft.summaryHash ||
      params.expectedPayloadHash !== draft.publicDraft.payloadHash ||
      typeof params.password !== "string" ||
      !params.password
    )
      throw new Error("Cardano approval mismatch");
    const reservation = JSON.stringify(draft.owner);
    if (this.#reserved.has(reservation))
      throw new Error(CARDANO_SEND_CONFLICT_PENDING_MESSAGE);
    // Synchronous reservation and challenge consumption precede the first await.
    this.#reserved.add(reservation);
    this.approvals.delete(params.approvalId);
    const operationId = randomId();
    let intent: OutgoingIntent | undefined;
    let permit:
      | { draft: DraftRecord; intent: OutgoingIntent; dispatched: boolean }
      | undefined;
    let signedCbor: string | undefined;
    let accepted = false;
    let intentAcknowledged = false;
    try {
      if (!(await this.#checkPassword(params.password)))
        throw new Error("Invalid password");
      this.assertDraft(draft, params.chainId);
      if (await this.hasCapturedOutgoing(draft))
        throw new Error(CARDANO_SEND_CONFLICT_PENDING_MESSAGE);
      this.assertDraft(draft, params.chainId);
      const snapshot = await draft.manager.inspectSendSigningSnapshot(draft.tx);
      this.assertDraft(draft, params.chainId);
      if (
        snapshot.bodyCbor !== draft.bodyCbor ||
        snapshot.bodyHash !== draft.publicDraft.bodyHash ||
        JSON.stringify(snapshot) !== JSON.stringify(draft.signingSnapshot)
      )
        throw new Error("Cardano draft body changed");
      this.#signingPermits.set(snapshot.bodyHash, { draft, snapshot });
      const signed = await draft.tx.sign();
      this.assertDraft(draft, params.chainId);
      if (this.#signingPermits.has(snapshot.bodyHash))
        throw new Error("Cardano SDK did not consume signing permit");
      const validated = await draft.manager.validateSendSignedTransaction(
        signed.cbor,
        draft.bodyCbor
      );
      this.assertDraft(draft, params.chainId);
      signedCbor = validated.cbor;
      if (!this.journal) throw new Error("Outgoing journal unavailable");
      intent = Object.freeze({
        schema: 1,
        operationId,
        txId: validated.txId,
        owner: copy(draft.publicDraft.owner),
        summary: copy(draft.publicDraft.summary),
        bodyHash: draft.publicDraft.bodyHash,
        payloadHash: draft.publicDraft.payloadHash,
        summaryHash: draft.publicDraft.summaryHash,
        createdAt: Date.now(),
        phase: "prepared",
      });
      await this.journal.prepare(intent);
      intentAcknowledged = true;
      this.assertDraft(draft, params.chainId);
      permit = { draft, intent, dispatched: false };
      this.#submissionPermits.set(signedCbor, permit);
      await draft.manager.submitTx(signedCbor);
      if (!permit.dispatched)
        throw new Error("Cardano SDK did not consume dispatch ticket");
      // Persist against captured A even when its runtime was revoked after acceptance.
      await this.journal.outcome(intent, "accepted");
      accepted = true;
      this.assertOwner(draft);
      return {
        operationId,
        txId: validated.txId,
        owner: copy(intent.owner),
        status: "accepted",
      };
    } catch (error) {
      if (intent && this.journal && !accepted && intentAcknowledged) {
        try {
          await this.journal.outcome(
            intent,
            permit?.dispatched ? "unknown" : "rejected_before_dispatch"
          );
        } catch {
          /* Keep ambiguous durable exclusion when acknowledgement fails. */
        }
      }
      throw error;
    } finally {
      this.#signingPermits.delete(draft.publicDraft.bodyHash);
      if (signedCbor) this.#submissionPermits.delete(signedCbor);
      this.#reserved.delete(reservation);
      this.drafts.delete(draftId!);
    }
  }
  async hasOutgoing(chainId: string): Promise<boolean> {
    const captured = await this.capture(chainId);
    return this.hasCapturedOutgoing(captured);
  }
  private async hasCapturedOutgoing(captured: Captured): Promise<boolean> {
    const markerKey = JSON.stringify([
      captured.owner.vaultId,
      captured.owner.accountIndex,
      captured.owner.fullChainId,
    ]);
    const markers = this.locallyPendingSentTxs.get(markerKey);
    if (
      markers &&
      [...markers.values()].some((v) => Date.now() - v.createdAt <= TTL)
    )
      return true;
    const outgoing = captured.manager.getWallet?.()?.transactions?.outgoing;
    for (const stream of [outgoing?.signed$, outgoing?.inFlight$]) {
      const rows: unknown[] = await firstValueFrom(stream ?? of([]));
      this.assertOwner(captured);
      if (rows?.length) return true;
    }
    if (!this.journal) return false;
    const rows = await this.journal.scan();
    this.assertOwner(captured);
    return rows.some(
      ({ intent, status }) =>
        intent.owner.vaultId === captured.owner.vaultId &&
        intent.owner.accountIndex === captured.owner.accountIndex &&
        intent.owner.fullChainId === captured.owner.fullChainId &&
        status !== "confirmed" &&
        status !== "rejected_before_dispatch"
    );
  }
  /** Status only: captured-chain lookup; never creates a permit or replays a transaction. */
  async reconcile() {
    if (!this.journal) throw new Error("Outgoing journal unavailable");
    const records = await this.journal.scan();
    const current = this.host.getOwner();
    const manager = this.host.getManager();
    return Promise.all(
      records.map(async (record) => {
        const { intent } = record;
        if (
          !manager ||
          current.vaultId !== intent.owner.vaultId ||
          current.accountIndex !== intent.owner.accountIndex ||
          current.fullChainId !== intent.owner.fullChainId
        )
          return { ...record, history: undefined };
        const captured = { owner: Object.freeze({ ...current }), manager };
        try {
          this.assertOwner(captured);
          const provider = manager.getChainHistoryProvider();
          const txs = await provider.transactionsByHashes({
            ids: [intent.txId],
          });
          this.assertOwner(captured);
          const addresses = await manager.getAddresses();
          if (!Array.isArray(addresses))
            throw new Error("Cardano addresses unavailable");
          this.assertOwner(captured);
          const tx = txs.find((t: any) => t.id === intent.txId);
          if (!tx) return { ...record, history: undefined };
          const history = await projectCapturedTransaction(
            tx,
            manager.getWallet(),
            provider,
            addresses.map((a: any) => a.address)
          );
          this.assertOwner(captured);
          await this.journal!.outcome(intent, "confirmed");
          return { ...record, status: "confirmed" as const, history };
        } catch {
          return { ...record, history: undefined };
        }
      })
    );
  }
  private assertOwner(captured: Captured): void {
    const current = this.host.getOwner();
    if (
      JSON.stringify(current) !== JSON.stringify(captured.owner) ||
      this.host.getManager() !== captured.manager
    )
      throw new Error("Cardano transaction owner revoked");
  }
  private async capture(chainId: string): Promise<Captured> {
    const owner = this.host.getOwner();
    if (owner.fullChainId !== chainId)
      throw new Error("Cardano transaction chain mismatch");
    const previous = this.host.getManager();
    await this.host.ensureReady();
    const manager = this.host.getManager();
    if (!manager || (previous && previous !== manager))
      throw new Error("Cardano transaction manager revoked");
    const captured = { owner: Object.freeze({ ...owner }), manager };
    this.assertOwner(captured);
    return captured;
  }
  async estimate(request: SendAdaRequest) {
    const params = copy(request);
    const captured = await this.capture(params.chainId);
    this.assertOwner(captured);
    if (await this.hasCapturedOutgoing(captured))
      throw new Error(CARDANO_SEND_CONFLICT_PENDING_MESSAGE);
    this.assertOwner(captured);
    const result = await captured.manager.buildSendAdaTxDraftOutcome({
      to: params.to,
      amount: params.amount,
      memo: params.memo,
      assets: params.assets
        ? new Map(params.assets.map((a) => [a.assetId, a.amount]))
        : undefined,
    });
    this.assertOwner(captured);
    return result;
  }
  async build(request: SendAdaRequest): Promise<BuildSendAdaTxDraftResult> {
    // Copy before the first await: callers cannot mutate a queued request.
    const params = copy(request);
    const captured = await this.capture(params.chainId);
    this.assertOwner(captured);
    if (await this.hasCapturedOutgoing(captured))
      throw new Error(CARDANO_SEND_CONFLICT_PENDING_MESSAGE);
    this.assertOwner(captured);
    const result = await captured.manager.buildSendAdaTxDraftOutcome({
      to: params.to,
      amount: params.amount,
      memo: params.memo,
      assets: params.assets
        ? new Map(params.assets.map((a) => [a.assetId, a.amount]))
        : undefined,
    });
    this.assertOwner(captured);
    if (result.kind === "minimum_violation") return copy(result);
    const inspection = await result.tx.inspect();
    this.assertOwner(captured);
    const fingerprint = fingerprintCardanoTransactionBody(inspection?.body);
    const signingSnapshot = await captured.manager.inspectSendSigningSnapshot(
      result.tx
    );
    this.assertOwner(captured);
    if (
      signingSnapshot.bodyCbor !== fingerprint.bodyCbor ||
      signingSnapshot.bodyHash !== fingerprint.bodyHash
    )
      throw new Error("Cardano draft body changed during inspection");
    const addresses = await captured.manager.getAddresses();
    this.assertOwner(captured);
    const sender = Array.isArray(addresses) ? addresses[0]?.address : undefined;
    if (typeof sender !== "string" || !sender)
      throw new Error("Cardano transaction sender unavailable");
    const summary: SendAdaSummary = {
      ...params,
      fee: result.fee,
      total: result.total,
      minAdaForTokens: result.minAdaForTokens,
      networkId: captured.owner.fullChainId,
      selectedAccountAddress: sender,
    };
    const createdAt = Date.now();
    const publicDraft: SendAdaDraft = {
      kind: "draft",
      draftId: randomId(),
      createdAt,
      expiresAt: createdAt + TTL,
      bodyHash: fingerprint.bodyHash,
      payloadHash: hash({ owner: captured.owner, summary, ...fingerprint }),
      summaryHash: computeDraftSummaryHash(summary),
      summary: copy(summary),
      owner: {
        vaultId: captured.owner.vaultId,
        accountIndex: captured.owner.accountIndex,
        fullChainId: captured.owner.fullChainId,
      },
    };
    this.assertOwner(captured);
    this.drafts.set(publicDraft.draftId, {
      ...captured,
      publicDraft,
      tx: result.tx,
      bodyCbor: fingerprint.bodyCbor,
      signingSnapshot,
      bindingHash: hash(publicDraft),
    });
    return copy(publicDraft);
  }
  async requestApproval(
    draftId: string,
    chainId: string
  ): Promise<SendAdaApproval> {
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error("Cardano draft unavailable");
    this.assertDraft(draft, chainId);
    const inspected = await draft.tx.inspect();
    this.assertDraft(draft, chainId);
    const fingerprint = fingerprintCardanoTransactionBody(inspected?.body);
    if (
      fingerprint.bodyCbor !== draft.bodyCbor ||
      fingerprint.bodyHash !== draft.publicDraft.bodyHash
    )
      throw new Error("Cardano draft body changed");
    // A new explicit challenge supersedes any previous one for this draft.
    if (draft.approvalId) this.approvals.delete(draft.approvalId);
    const approvalId = randomId();
    draft.approvalId = approvalId;
    this.approvals.set(approvalId, draftId);
    const { kind: _kind, ...view } = copy(draft.publicDraft);
    return { ...view, approvalId };
  }
  private assertDraft(draft: DraftRecord, chainId: string): void {
    this.assertOwner(draft);
    if (
      chainId !== draft.owner.fullChainId ||
      Date.now() >= draft.publicDraft.expiresAt ||
      hash(draft.publicDraft) !== draft.bindingHash ||
      computeDraftSummaryHash(draft.publicDraft.summary) !==
        draft.publicDraft.summaryHash
    )
      throw new Error("Cardano draft invalid, changed or expired");
  }
  discard(draftId: string, chainId: string): void {
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error("Cardano draft unavailable");
    if (chainId !== draft.owner.fullChainId)
      throw new Error("Cardano transaction chain mismatch");
    if (draft.approvalId) this.approvals.delete(draft.approvalId);
    this.drafts.delete(draftId);
  }
}
