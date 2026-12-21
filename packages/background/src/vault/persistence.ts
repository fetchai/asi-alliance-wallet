import { KVStore } from "@keplr-wallet/common";
import { Hash } from "@keplr-wallet/crypto";
import { Buffer } from "buffer/";

export interface PersistenceBackend {
  read(key: string): Promise<string | undefined>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  listOwnKeys(): Promise<string[]>;
}

export const ACTIVE_KEY = "persistence/v1/active";
export const CANDIDATE_PREFIX = "persistence/v1/candidate/";
const candidatePattern =
  /^persistence\/v1\/candidate\/(0|[1-9][0-9]*)-[0-9a-f]{32}$/;
export function isPersistenceKey(key: string): boolean {
  return key === ACTIVE_KEY || candidatePattern.test(key);
}

/** This capability is deliberately physical removal, never KVStore.set(null). */
export interface PersistenceKVStore extends KVStore {
  remove(key: string): Promise<void>;
  listKeys(): Promise<string[]>;
}
export function persistenceBackend(store: KVStore): PersistenceBackend {
  if (
    !store.remove ||
    !store.listKeys ||
    store.persistenceCleanupAvailable?.() === false
  )
    throw new Error("Persistence requires physical deletion and enumeration");
  const check = (key: string) => {
    if (!isPersistenceKey(key)) throw new Error("Invalid persistence key");
  };
  return {
    async read(key) {
      check(key);
      return store.get<string>(key);
    },
    async write(key, value) {
      check(key);
      await store.set(key, value);
    },
    async remove(key) {
      check(key);
      if (key === ACTIVE_KEY) throw new Error("Cannot remove active pointer");
      if (!store.remove) throw new Error("Physical deletion unavailable");
      await store.remove(key);
    },
    async listOwnKeys() {
      if (!store.listKeys) throw new Error("Key enumeration unavailable");
      return (await store.listKeys()).filter(isPersistenceKey);
    },
  };
}

export interface PasswordCryptoState {
  passwordCipher: string;
  userPasswordMac: string;
  aesCounterCipher: string;
  userPasswordSalt: string;
  aesCounterSalt: string;
}
export interface SerializedVault {
  id: string;
  insensitive: Record<string, unknown>;
  sensitive: string;
}
export interface PersistencePayload {
  vaultMap: Record<string, SerializedVault[]>;
  crypto: PasswordCryptoState | null;
  selectedVaultId: string | null;
  migration: { version: 1; complete: boolean; mapping: Record<string, string> };
  enabledChains: Record<string, string[]>;
  session: { epoch: number; revoked: boolean };
  metadataRevision: number;
}
export interface Generation {
  schema: 1;
  generation: number;
  parent: number;
  payload: PersistencePayload;
  hash: string;
}
interface Pointer {
  schema: 1;
  generation: number;
  key: string;
  hash: string;
}

export function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value))
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${Array.from(value, canonical).join(",")}]`;
  if (
    value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    if (Object.keys(value).includes("__proto__"))
      throw new Error("Prototype key disallowed");
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical(
            (value as Record<string, unknown>)[key]
          )}`
      )
      .join(",")}}`;
  }
  throw new Error("Noncanonical persistence value");
}
export function persistenceHash(value: unknown): string {
  return Buffer.from(Hash.sha256(Buffer.from(canonical(value)))).toString(
    "hex"
  );
}
function object(value: unknown): asserts value is Record<string, any> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new Error("Invalid persistence object");
}
function fields(
  value: unknown,
  names: string[]
): asserts value is Record<string, any> {
  object(value);
  if (Object.keys(value).sort().join(",") !== names.sort().join(","))
    throw new Error("Unexpected persistence fields");
}
function integer(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new Error("Invalid persistence integer");
}
export function isHex(value: unknown, bytes?: number): value is string {
  return (
    typeof value === "string" &&
    /^(?:[0-9a-f]{2})+$/.test(value) &&
    (bytes === undefined || value["length"] === bytes * 2)
  );
}
export function validatePayload(
  value: unknown
): asserts value is PersistencePayload {
  fields(value, [
    "vaultMap",
    "crypto",
    "selectedVaultId",
    "migration",
    "enabledChains",
    "session",
    "metadataRevision",
  ]);
  canonical(value);
  object(value["vaultMap"]);
  const ids = new Set<string>();
  const keyRingIds = new Set<string>();
  for (const [type, vaults] of Object.entries(value["vaultMap"])) {
    if (!type || !Array.isArray(vaults))
      throw new Error("Invalid vault collection");
    for (const vault of vaults) {
      fields(vault, ["id", "insensitive", "sensitive"]);
      if (
        typeof vault["id"] !== "string" ||
        !vault["id"] ||
        ids.has(vault["id"])
      )
        throw new Error("Invalid or duplicate vault ID");
      ids.add(vault["id"]);
      if (type === "keyRing") keyRingIds.add(vault["id"]);
      object(vault["insensitive"]);
      if (
        typeof vault["sensitive"] !== "string" ||
        !vault["sensitive"].startsWith("__uint8array__") ||
        !isHex(vault["sensitive"].slice(14))
      )
        throw new Error("Invalid vault ciphertext");
    }
  }
  if (value["crypto"] !== null) {
    fields(value["crypto"], [
      "passwordCipher",
      "userPasswordMac",
      "aesCounterCipher",
      "userPasswordSalt",
      "aesCounterSalt",
    ]);
    for (const [key, bytes] of Object.entries({
      passwordCipher: 32,
      userPasswordMac: 32,
      aesCounterCipher: 16,
      userPasswordSalt: 16,
      aesCounterSalt: 16,
    })) {
      if (!isHex(value["crypto"][key], bytes))
        throw new Error("Invalid password crypto state");
    }
  }
  if (
    value["selectedVaultId"] !== null &&
    !keyRingIds.has(value["selectedVaultId"])
  )
    throw new Error("Invalid selected vault reference");
  fields(value["migration"], ["version", "complete", "mapping"]);
  if (
    value["migration"]["version"] !== 1 ||
    typeof value["migration"]["complete"] !== "boolean"
  )
    throw new Error("Invalid migration state");
  object(value["migration"]["mapping"]);
  for (const id of Object.values(value["migration"]["mapping"]))
    if (!keyRingIds.has(id as string))
      throw new Error("Invalid migration reference");
  object(value["enabledChains"]);
  for (const [id, chains] of Object.entries(value["enabledChains"])) {
    if (
      !keyRingIds.has(id) ||
      !Array.isArray(chains) ||
      chains.some((chain) => typeof chain !== "string" || !chain) ||
      new Set(chains).size !== chains.length
    )
      throw new Error("Invalid enabled chains reference");
  }
  fields(value["session"], ["epoch", "revoked"]);
  integer(value["session"]["epoch"]);
  if (typeof value["session"]["revoked"] !== "boolean")
    throw new Error("Invalid session policy");
  integer(value["metadataRevision"]);
  if (
    value["crypto"] === null &&
    (ids.size ||
      value["selectedVaultId"] !== null ||
      Object.keys(value["enabledChains"]).length ||
      Object.keys(value["migration"]["mapping"]).length ||
      !value["session"]["revoked"])
  )
    throw new Error("Invalid unsigned tombstone");
}
function parseCanonical(value: unknown): any {
  if (typeof value !== "string")
    throw new Error("Persistence record is not a canonical string");
  const parsed = JSON.parse(value);
  if (canonical(parsed) !== value)
    throw new Error("Noncanonical persistence record");
  return parsed;
}
function parsePointer(value: unknown): Pointer {
  const pointer = parseCanonical(value);
  fields(pointer, ["schema", "generation", "key", "hash"]);
  integer(pointer["generation"]);
  if (
    pointer["schema"] !== 1 ||
    typeof pointer["key"] !== "string" ||
    !candidatePattern.test(pointer["key"]) ||
    !pointer["key"].startsWith(
      `${CANDIDATE_PREFIX}${pointer["generation"]}-`
    ) ||
    !isHex(pointer["hash"], 32)
  )
    throw new Error("Invalid active pointer");
  return pointer as Pointer;
}
function parseGeneration(value: unknown, pointer: Pointer): Generation {
  const record = parseCanonical(value);
  fields(record, ["schema", "generation", "parent", "payload", "hash"]);
  integer(record["generation"]);
  if (
    record["schema"] !== 1 ||
    record["generation"] !== pointer["generation"] ||
    record["parent"] !== record["generation"] - 1 ||
    record["hash"] !== pointer["hash"]
  )
    throw new Error("Invalid active generation");
  const { hash, ...body } = record;
  if (persistenceHash(body) !== hash)
    throw new Error("Persistence hash mismatch");
  validatePayload(record["payload"]);
  return record as Generation;
}
export class RecoveryRequiredError extends Error {
  constructor() {
    super("Persistence outcome unknown; recovery required");
  }
}

/** One instance per process/namespace. All patches execute against recovered state under FIFO. */
export class VaultPersistence {
  private tail: Promise<unknown> = Promise.resolve();
  private current?: { pointer: Pointer; record: Generation };
  private initialized = false;
  private uncertain = false;
  constructor(
    private readonly backend: PersistenceBackend,
    private readonly warn: (message: string) => void = () => undefined
  ) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
  private async readActive(): Promise<
    { pointer: Pointer; record: Generation } | undefined
  > {
    const bytes = await this.backend.read(ACTIVE_KEY);
    if (bytes === undefined) return undefined;
    const pointer = parsePointer(bytes);
    const record = parseGeneration(
      await this.backend.read(pointer["key"]),
      pointer
    );
    return { pointer, record };
  }
  async init(): Promise<Generation | undefined> {
    return this.serial(async () => {
      this.current = await this.readActive();
      this.initialized = true;
      this.uncertain = false;
      await this.cleanup(
        new Set(this.current ? [this.current.pointer.key] : [])
      );
      return this.snapshot();
    });
  }
  snapshot(): Generation | undefined {
    return this.current
      ? JSON.parse(canonical(this.current.record))
      : undefined;
  }
  private async cleanup(retained: Set<string>): Promise<void> {
    try {
      for (const orphan of await this.backend.listOwnKeys()) {
        if (
          orphan !== ACTIVE_KEY &&
          !retained.has(orphan) &&
          candidatePattern.test(orphan)
        )
          await this.backend.remove(orphan);
      }
    } catch (_) {
      this.warn(
        "Persistence cleanup failed; retry on startup or a later commit"
      );
    }
  }
  commit(
    patch: (
      previous: PersistencePayload | undefined
    ) => Promise<PersistencePayload> | PersistencePayload,
    guard: () => void = () => undefined
  ): Promise<Generation> {
    return this.serial(async () => {
      if (!this.initialized || this.uncertain)
        throw new RecoveryRequiredError();
      // Read errors and corrupt active state must never be interpreted as empty.
      const previous = await this.readActive();
      if (
        canonical(previous?.pointer ?? null) !==
        canonical(this.current?.pointer ?? null)
      ) {
        this.uncertain = true;
        throw new RecoveryRequiredError();
      }
      const payload = await patch(
        previous ? JSON.parse(canonical(previous.record["payload"])) : undefined
      );
      validatePayload(payload);
      guard();
      const generation = previous ? previous.record["generation"] + 1 : 0;
      integer(generation);
      const body = {
        schema: 1 as const,
        generation,
        parent: generation - 1,
        payload,
      };
      const record: Generation = { ...body, hash: persistenceHash(body) };
      const random = new Uint8Array(16);
      crypto.getRandomValues(random);
      const key = `${CANDIDATE_PREFIX}${generation}-${Buffer.from(
        random
      ).toString("hex")}`;
      const pointer: Pointer = {
        schema: 1,
        generation,
        key,
        hash: record["hash"],
      };
      const bytes = canonical(record);
      await this.backend.write(key, bytes);
      if ((await this.backend.read(key)) !== bytes)
        throw new Error("Candidate readback mismatch");
      parseGeneration(bytes, pointer);
      guard();
      try {
        await this.backend.write(ACTIVE_KEY, canonical(pointer));
        const recovered = await this.readActive();
        if (canonical(recovered?.pointer ?? null) !== canonical(pointer))
          throw new RecoveryRequiredError();
        this.current = recovered;
      } catch (error) {
        try {
          const recovered = await this.readActive();
          if (canonical(recovered?.pointer ?? null) === canonical(pointer)) {
            this.current = recovered;
          } else if (
            canonical(recovered?.pointer ?? null) ===
            canonical(previous?.pointer ?? null)
          ) {
            throw error;
          } else {
            this.uncertain = true;
            throw new RecoveryRequiredError();
          }
        } catch (recoveryError) {
          if (recoveryError !== error) {
            this.uncertain = true;
            throw new RecoveryRequiredError();
          }
          throw error;
        }
      }
      // Cleanup is not part of the acknowledged commit and cannot erase active.
      await this.cleanup(
        new Set([key, ...(previous ? [previous.pointer.key] : [])])
      );
      return this.snapshot()!;
    });
  }
}
