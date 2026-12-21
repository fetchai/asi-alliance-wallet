import type { KVStore } from "@keplr-wallet/common";
import { Hash } from "@keplr-wallet/crypto";
import { Buffer } from "buffer/";
import type { SendAdaSummary, TransactionOwner } from "./transaction-types";

export type OutgoingIntent = Readonly<{
  schema: 1;
  operationId: string;
  txId: string;
  owner: TransactionOwner;
  summary: SendAdaSummary;
  bodyHash: string;
  payloadHash: string;
  summaryHash: string;
  createdAt: number;
  phase: "prepared";
}>;
export type OutgoingPhase =
  | "accepted"
  | "unknown"
  | "rejected_before_dispatch"
  | "confirmed";
export type OutgoingOutcome = Readonly<{
  schema: 1;
  operationId: string;
  sequence: number;
  intentHash: string;
  owner: TransactionOwner;
  txId: string;
  phase: OutgoingPhase;
  createdAt: number;
}>;
export type OutgoingRecord = Readonly<{
  intent: OutgoingIntent;
  outcomes: readonly OutgoingOutcome[];
  status: OutgoingPhase | "pending_unknown";
}>;
export function canonicalJournalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error("Invalid outgoing journal value");
    return json;
  }
  if (Array.isArray(value))
    return `[${value.map(canonicalJournalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJournalJson((value as any)[key])}`
    )
    .join(",")}}`;
}
export const outgoingIntentHash = (intent: OutgoingIntent): string =>
  Buffer.from(Hash.sha256(Buffer.from(canonicalJournalJson(intent)))).toString(
    "hex"
  );
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const hex = (value: unknown, size: number) =>
  typeof value === "string" && new RegExp(`^[a-f0-9]{${size}}$`).test(value);
function exactKeys(value: any, keys: string[]): void {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== [...keys].sort().join()
  )
    throw new Error("Corrupt outgoing journal schema");
}
function validateOwner(owner: TransactionOwner) {
  exactKeys(owner, ["vaultId", "accountIndex", "fullChainId"]);
  if (
    typeof owner.vaultId !== "string" ||
    !owner.vaultId ||
    !Number.isSafeInteger(owner.accountIndex) ||
    owner.accountIndex < 0 ||
    owner.accountIndex >= 0x80000000 ||
    typeof owner.fullChainId !== "string" ||
    !owner.fullChainId.startsWith("cardano-")
  )
    throw new Error("Corrupt outgoing journal owner");
}
function validateIntent(intent: OutgoingIntent): void {
  exactKeys(intent, [
    "schema",
    "operationId",
    "txId",
    "owner",
    "summary",
    "bodyHash",
    "payloadHash",
    "summaryHash",
    "createdAt",
    "phase",
  ]);
  validateOwner(intent.owner);
  if (
    intent.schema !== 1 ||
    intent.phase !== "prepared" ||
    !hex(intent.operationId, 32) ||
    ![
      intent.txId,
      intent.bodyHash,
      intent.payloadHash,
      intent.summaryHash,
    ].every((v) => hex(v, 64)) ||
    !Number.isSafeInteger(intent.createdAt) ||
    intent.createdAt < 0
  )
    throw new Error("Corrupt outgoing journal intent");
  const required = [
    "to",
    "amount",
    "chainId",
    "fee",
    "total",
    "minAdaForTokens",
    "networkId",
    "selectedAccountAddress",
  ];
  const allowed = [...required, "memo", "assets"];
  if (
    !intent.summary ||
    Object.keys(intent.summary).some((k) => !allowed.includes(k)) ||
    required.some((k) => typeof (intent.summary as any)[k] !== "string") ||
    intent.summary.chainId !== intent.owner.fullChainId ||
    intent.summary.networkId !== intent.owner.fullChainId
  )
    throw new Error("Corrupt outgoing journal summary");
  if (
    intent.summary.memo !== undefined &&
    typeof intent.summary.memo !== "string"
  )
    throw new Error("Corrupt outgoing journal memo");
  if (intent.summary.assets !== undefined) {
    if (!Array.isArray(intent.summary.assets))
      throw new Error("Corrupt outgoing journal assets");
    for (const asset of intent.summary.assets) {
      exactKeys(asset, ["assetId", "amount"]);
      if (typeof asset.assetId !== "string" || typeof asset.amount !== "string")
        throw new Error("Corrupt outgoing journal asset");
    }
  }
}
function validateOutcome(
  outcome: OutgoingOutcome,
  intent: OutgoingIntent
): void {
  exactKeys(outcome, [
    "schema",
    "operationId",
    "sequence",
    "intentHash",
    "owner",
    "txId",
    "phase",
    "createdAt",
  ]);
  validateOwner(outcome.owner);
  if (
    outcome.schema !== 1 ||
    outcome.operationId !== intent.operationId ||
    outcome.txId !== intent.txId ||
    outcome.intentHash !== outgoingIntentHash(intent) ||
    canonicalJournalJson(outcome.owner) !==
      canonicalJournalJson(intent.owner) ||
    !Number.isSafeInteger(outcome.sequence) ||
    outcome.sequence < 1 ||
    !Number.isSafeInteger(outcome.createdAt) ||
    outcome.createdAt < 0 ||
    !["accepted", "unknown", "rejected_before_dispatch", "confirmed"].includes(
      outcome.phase
    )
  )
    throw new Error("Corrupt outgoing journal outcome");
}

/** One production-root instance, one FIFO. No index or automatic transport replay. */
export class CardanoOutgoingJournal {
  #tail: Promise<unknown> = Promise.resolve();
  readonly #store: KVStore;
  constructor(store: KVStore) {
    this.#store = store;
  }
  #queue<T>(task: () => Promise<T>): Promise<T> {
    const job = this.#tail.then(task);
    this.#tail = job.catch(() => undefined);
    return job;
  }
  #checkStore(): void {
    if (
      !this.#store ||
      typeof this.#store.listKeys !== "function" ||
      typeof this.#store.get !== "function" ||
      typeof this.#store.set !== "function"
    )
      throw new Error("Outgoing journal enumeration unavailable");
  }
  async #append(key: string, record: unknown): Promise<void> {
    // A delegated store may expose listKeys while its backing store cannot
    // enumerate. Exercise and validate that read capability before any write.
    await this.#scan();
    if ((await this.#store.get(key)) !== undefined)
      throw new Error("Outgoing journal record already exists");
    const expected = canonicalJournalJson(record);
    await this.#store.set(key, clone(record));
    const readback = await this.#store.get(key);
    if (canonicalJournalJson(readback) !== expected)
      throw new Error("Outgoing journal acknowledgement mismatch");
  }
  prepare(intent: OutgoingIntent): Promise<OutgoingIntent> {
    const snapshot = clone(intent);
    validateIntent(snapshot);
    return this.#queue(async () => {
      await this.#append(`intent/${snapshot.operationId}`, snapshot);
      return clone(snapshot);
    });
  }
  outcome(
    intent: OutgoingIntent,
    phase: OutgoingPhase,
    createdAt = Date.now()
  ): Promise<OutgoingOutcome> {
    const snapshot = clone(intent);
    validateIntent(snapshot);
    return this.#queue(async () => {
      const records = await this.#scan();
      const record = records.find(
        (r) => r.intent.operationId === snapshot.operationId
      );
      if (
        !record ||
        canonicalJournalJson(record.intent) !== canonicalJournalJson(snapshot)
      )
        throw new Error("Outgoing journal intent mismatch");
      if (
        phase === "rejected_before_dispatch" &&
        record.outcomes.some((o) => o.phase !== "rejected_before_dispatch")
      )
        throw new Error("Outgoing dispatched intent cannot be released");
      const outcome: OutgoingOutcome = {
        schema: 1,
        operationId: snapshot.operationId,
        sequence: record.outcomes.length + 1,
        intentHash: outgoingIntentHash(snapshot),
        owner: clone(snapshot.owner),
        txId: snapshot.txId,
        phase,
        createdAt,
      };
      validateOutcome(outcome, snapshot);
      await this.#append(
        `outcome/${snapshot.operationId}/${outcome.sequence}`,
        outcome
      );
      return clone(outcome);
    });
  }
  scan(): Promise<OutgoingRecord[]> {
    return this.#queue(() => this.#scan());
  }
  async #scan(): Promise<OutgoingRecord[]> {
    this.#checkStore();
    const keys = await this.#store.listKeys!();
    if (!Array.isArray(keys) || new Set(keys).size !== keys.length)
      throw new Error("Corrupt outgoing journal keys");
    const intents = new Map<string, OutgoingIntent>();
    const outcomes = new Map<string, OutgoingOutcome[]>();
    for (const key of keys) {
      const value = await this.#store.get<any>(key);
      if (/^intent\/[a-f0-9]{32}$/.test(key)) {
        validateIntent(value);
        if (key !== `intent/${value.operationId}`)
          throw new Error("Outgoing journal key mismatch");
        intents.set(value.operationId, clone(value));
      } else if (/^outcome\/[a-f0-9]{32}\/[1-9][0-9]*$/.test(key)) {
        if (!value || key !== `outcome/${value.operationId}/${value.sequence}`)
          throw new Error("Outgoing journal key mismatch");
        outcomes.set(value.operationId, [
          ...(outcomes.get(value.operationId) ?? []),
          clone(value),
        ]);
      } else throw new Error("Corrupt outgoing journal key");
    }
    for (const id of outcomes.keys())
      if (!intents.has(id)) throw new Error("Orphan outgoing journal outcome");
    return [...intents.values()].map((intent) => {
      const list = (outcomes.get(intent.operationId) ?? []).sort(
        (a, b) => a.sequence - b.sequence
      );
      list.forEach((outcome, i) => {
        validateOutcome(outcome, intent);
        if (outcome.sequence !== i + 1)
          throw new Error("Outgoing journal sequence gap");
      });
      return {
        intent,
        outcomes: list,
        status: list.length ? list[list.length - 1].phase : "pending_unknown",
      };
    });
  }
}
