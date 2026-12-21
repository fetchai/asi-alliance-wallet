import { isServiceWorker, KVStore } from "@keplr-wallet/common";
import { JSONUint8Array } from "@keplr-wallet/router";
import { makeObservable, observable, runInAction } from "mobx";
import { computedFn } from "mobx-utils";
import { Buffer } from "buffer/";
import AES, { Counter } from "aes-js";
import pbkdf2 from "pbkdf2";
import { Hash } from "@keplr-wallet/crypto";
import { PlainObject, Vault } from "./types";
import {
  canonical,
  Generation,
  isHex,
  PasswordCryptoState,
  persistenceBackend,
  persistenceHash,
  PersistencePayload,
  validatePayload,
  VaultPersistence,
} from "./persistence";

type VaultRemovedHandler = (
  type: string,
  vaultId: string
) => void | Promise<void>;
interface SessionEnvelope {
  schema: 1;
  epoch: number;
  installationBinding: string;
  cryptoBinding: string;
  passwordHex: string;
  aesCounterHex: string;
}
export interface VaultTransitionSections {
  selectedVaultId: string | null;
  migration: PersistencePayload["migration"];
  enabledChains: PersistencePayload["enabledChains"];
}
export class VaultOperationRevokedAfterCommitError extends Error {
  readonly committed = true;
  constructor(readonly generation: number) {
    super("Vault operation committed, but its session was revoked");
  }
}
export interface VaultRemovalCallbackFailure {
  type: string;
  vaultId: string;
  handlerIndex: number;
  cause: unknown;
}
export class VaultRemovalCallbacksAfterCommitError extends Error {
  readonly committed = true;
  constructor(
    readonly generation: number,
    readonly callbackFailures: VaultRemovalCallbackFailure[]
  ) {
    super("Vault removal committed, but removal callbacks failed");
  }
}
export type VaultSessionTransition = {
  epoch: number;
  reason: "signup" | "unlock" | "restore" | "lock" | "password" | "delete";
  locked: boolean;
};

export class VaultService {
  private sessionEpoch = 0;
  private readonly sessionHandlers = new Set<
    (event: VaultSessionTransition) => void
  >();

  get vaultSessionEpoch(): number {
    return this.sessionEpoch;
  }

  addSessionTransitionHandler(
    handler: (event: VaultSessionTransition) => void
  ): () => void {
    this.sessionHandlers.add(handler);
    return () => {
      this.sessionHandlers.delete(handler);
    };
  }

  private notifySession(reason: VaultSessionTransition["reason"]): void {
    const event = { epoch: ++this.sessionEpoch, reason, locked: this.isLocked };
    for (const handler of Array.from(this.sessionHandlers)) handler(event);
  }
  @observable protected vaultMap: Map<string, Vault[]> = new Map();
  protected onVaultRemovedHandlers: VaultRemovedHandler[] = [];
  protected _isSignedUp = false;
  protected password: Uint8Array = new Uint8Array();
  protected aesCounter: Uint8Array = new Uint8Array();
  protected decryptedCache: Map<string, PlainObject> = new Map();
  protected userPasswordSalt = new Uint8Array();
  protected aesCounterSalt = new Uint8Array();
  protected readonly persistence: VaultPersistence;
  private initialPayload?: PersistencePayload;
  private revocation = 0;
  private ready = false;
  private unlockInProgress = false;
  private sessionTail: Promise<unknown> = Promise.resolve();
  constructor(
    protected readonly kvStore: KVStore,
    private readonly readTransitionSections?: () => Promise<VaultTransitionSections>
  ) {
    this.persistence = new VaultPersistence(
      persistenceBackend(kvStore),
      (message) => console.warn(message)
    );
    makeObservable(this);
  }
  async init(): Promise<void> {
    this.ready = false;
    this.revokeMemory();
    const token = this.revocation;
    const active = await this.persistence.init();
    if (active) this.publish(active);
    else {
      const names = [
        "passwordCipher",
        "userPasswordMac",
        "aesCounterCipher",
        "userPasswordSalt",
        "aesCounterSalt",
      ] as const;
      const values = await Promise.all(
        names.map((key) => this.kvStore.get<string | null>(key))
      );
      const vaultMap =
        (await this.kvStore.get<PersistencePayload["vaultMap"]>("vaultMap")) ??
        {};
      const hasCrypto = values.slice(0, 3).some((value) => value != null);
      let cryptoState: PasswordCryptoState | null = null;
      if (hasCrypto) {
        if (values.some((value) => value == null))
          throw new Error("Torn upstream crypto state; preserved for recovery");
        cryptoState = {
          passwordCipher: values[0]!,
          userPasswordMac: values[1]!,
          aesCounterCipher: values[2]!,
          userPasswordSalt: values[3]!,
          aesCounterSalt: values[4]!,
        };
      } else if (
        values.slice(3).some((value) => value != null && !isHex(value, 16))
      )
        throw new Error("Invalid upstream salts; preserved for recovery");
      else if (
        Object.values(vaultMap).some(
          (vaults) => !Array.isArray(vaults) || vaults.length
        )
      )
        throw new Error(
          "Unsigned upstream vault records; preserved for recovery"
        );
      const sections = this.readTransitionSections
        ? await this.readTransitionSections()
        : {
            selectedVaultId: null,
            migration: { version: 1 as const, complete: false, mapping: {} },
            enabledChains: {},
          };
      const payload: PersistencePayload = {
        vaultMap,
        crypto: cryptoState,
        ...sections,
        session: { epoch: 0, revoked: true },
        metadataRevision: 0,
      };
      if (
        payload.selectedVaultId === null &&
        (vaultMap["keyRing"] ?? []).length
      ) {
        payload.selectedVaultId = vaultMap["keyRing"][0].id;
      }
      validatePayload(payload);
      // Every fresh protocol installation, including empty unsigned state, commits generation0.
      // Original upstream bytes remain untouched; readiness/publication follow verified readback.
      const record = await this.persistence.commit(
        () => payload,
        () => {
          if (token !== this.revocation)
            throw new Error("Vault initialization revoked");
        }
      );
      if (token !== this.revocation)
        throw new VaultOperationRevokedAfterCommitError(record.generation);
      this.initialPayload = undefined;
      this.publish(record);
      // Unsigned salts belong to the future signup candidate, never separate durable keys.
      if (!cryptoState) {
        this.userPasswordSalt = new Uint8Array(16);
        crypto.getRandomValues(this.userPasswordSalt);
        this.aesCounterSalt = new Uint8Array(16);
        crypto.getRandomValues(this.aesCounterSalt);
      }
    }
    this.ready = true;
  }
  get isSignedUp(): boolean {
    return this._isSignedUp;
  }
  get isLocked(): boolean {
    return this.password.length === 0;
  }
  private ensureReady(): void {
    if (!this.ready) throw new Error("Vault recovery not ready");
  }
  private payload(): PersistencePayload {
    this.ensureReady();
    const value = this.persistence.snapshot()?.payload ?? this.initialPayload;
    if (!value) throw new Error("Vault state unavailable");
    return JSON.parse(canonical(value));
  }
  private publish(record: Generation): void {
    this.publishPayload(record.payload);
  }
  private publishPayload(payload: PersistencePayload): void {
    runInAction(() => {
      this.vaultMap = new Map(
        Object.entries(JSONUint8Array.unwrap(payload.vaultMap))
      );
    });
    this._isSignedUp = payload.crypto !== null;
    if (payload.crypto) {
      this.userPasswordSalt = Buffer.from(
        payload.crypto.userPasswordSalt,
        "hex"
      );
      this.aesCounterSalt = Buffer.from(payload.crypto.aesCounterSalt, "hex");
    }
  }
  private revokeMemory(): void {
    this.revocation++;
    this.password.fill(0);
    this.aesCounter.fill(0);
    this.password = new Uint8Array();
    this.aesCounter = new Uint8Array();
    this.decryptedCache.clear();
    this.notifySession("lock");
  }
  private guard(token: number, requireUnlock = true): void {
    this.ensureReady();
    if (token !== this.revocation || (requireUnlock && this.isLocked))
      throw new Error("Vault operation revoked");
  }
  private guardAfterCommit(
    token: number,
    record: Generation,
    requireUnlock = true
  ): void {
    try {
      this.guard(token, requireUnlock);
    } catch (_) {
      throw new VaultOperationRevokedAfterCommitError(record.generation);
    }
  }
  private async commit(
    patch: (
      previous: PersistencePayload
    ) => Promise<PersistencePayload> | PersistencePayload,
    guard: () => void = () => undefined
  ): Promise<Generation> {
    this.ensureReady();
    const record = await this.persistence.commit(
      (previous) => patch(previous ?? this.initialPayload!),
      guard
    );
    this.publish(record);
    return record;
  }
  captureOperationGuard(): () => void {
    this.ensureUnlockAndState();
    const token = this.revocation;
    return () => this.guard(token);
  }
  get persistenceGeneration(): number {
    return this.persistence.snapshot()!.generation;
  }
  get persistenceSections(): VaultTransitionSections {
    // Track authoritative publication, including section-only commits, in MobX consumers.
    this.vaultMap.size;
    const { selectedVaultId, migration, enabledChains } = this.payload();
    return { selectedVaultId, migration, enabledChains };
  }
  async updatePersistenceSections(
    patch: (previous: VaultTransitionSections) => VaultTransitionSections
  ): Promise<void> {
    this.ensureUnlockAndState();
    const token = this.revocation;
    const record = await this.commit(
      (previous) => ({
        ...previous,
        ...patch({
          selectedVaultId: previous.selectedVaultId,
          migration: previous.migration,
          enabledChains: previous.enabledChains,
        }),
      }),
      () => this.guard(token)
    );
    this.guardAfterCommit(token, record);
  }
  async signUp(userPassword: string): Promise<void> {
    this.ensureReady();
    if (!this.isLocked) throw new Error("Vault is already unlocked");
    const token = this.revocation;
    let password: Uint8Array = new Uint8Array();
    let counter: Uint8Array = new Uint8Array();
    try {
      const record = await this.commit(
        async (previous) => {
          if (previous.crypto) throw new Error("Vault is already signed up");
          const salt = new Uint8Array(16);
          crypto.getRandomValues(salt);
          const counterSalt = new Uint8Array(16);
          crypto.getRandomValues(counterSalt);
          const encrypted = await VaultService.generatePassword(
            userPassword,
            salt
          );
          password = encrypted.password;
          counter = new Uint8Array(16);
          crypto.getRandomValues(counter);
          return {
            ...previous,
            crypto: {
              passwordCipher: Buffer.from(encrypted.cipher).toString("hex"),
              userPasswordMac: Buffer.from(encrypted.mac).toString("hex"),
              aesCounterCipher: Buffer.from(
                VaultService.aesEncrypt(password, counterSalt, counter)
              ).toString("hex"),
              userPasswordSalt: Buffer.from(salt).toString("hex"),
              aesCounterSalt: Buffer.from(counterSalt).toString("hex"),
            },
            session: { ...previous.session, revoked: false },
          };
        },
        () => this.guard(token, false)
      );
      this.guardAfterCommit(token, record, false);
      this.password = password;
      this.aesCounter = counter;
      this.notifySession("signup");
      await this.saveSession(record, token);
    } finally {
      if (this.password !== password) password.fill(0);
      if (this.aesCounter !== counter) counter.fill(0);
    }
  }
  async checkUserPassword(userPassword: string): Promise<void> {
    this.ensureUnlockAndState();
    const token = this.revocation;
    const state = this.payload().crypto;
    if (!state) throw new Error("Vault is not signed up");
    const password = await VaultService.decryptPassword(
      userPassword,
      Buffer.from(state.userPasswordSalt, "hex"),
      Buffer.from(state.userPasswordMac, "hex"),
      Buffer.from(state.passwordCipher, "hex")
    );
    try {
      this.guard(token);
      if (persistenceHash(this.payload().crypto) !== persistenceHash(state))
        throw new Error("Password generation changed during verification");
      if (
        Buffer.from(password).toString("hex") !==
        Buffer.from(this.password).toString("hex")
      )
        throw new Error("Password unmatched");
    } finally {
      password.fill(0);
    }
  }
  async changeUserPassword(
    prevUserPassword: string,
    newUserPassword: string
  ): Promise<void> {
    this.ensureUnlockAndState();
    this.notifySession("password");
    const token = this.revocation;
    const record = await this.commit(
      async (previous) => {
        const state = previous.crypto;
        if (!state) throw new Error("Vault is not signed up");
        const password = await VaultService.decryptPassword(
          prevUserPassword,
          Buffer.from(state.userPasswordSalt, "hex"),
          Buffer.from(state.userPasswordMac, "hex"),
          Buffer.from(state.passwordCipher, "hex")
        );
        try {
          this.guard(token);
          if (
            Buffer.from(password).toString("hex") !==
            Buffer.from(this.password).toString("hex")
          )
            throw new Error("Password unmatched");
          const encrypted = await VaultService.encryptPassword(
            newUserPassword,
            Buffer.from(state.userPasswordSalt, "hex"),
            password
          );
          return {
            ...previous,
            crypto: {
              ...state,
              passwordCipher: Buffer.from(encrypted.cipher).toString("hex"),
              userPasswordMac: Buffer.from(encrypted.mac).toString("hex"),
            },
            session: { epoch: previous.session.epoch + 1, revoked: false },
          };
        } finally {
          password.fill(0);
        }
      },
      () => this.guard(token)
    );
    this.guardAfterCommit(token, record);
    this.revocation++;
    this.decryptedCache.clear();
    this.notifySession("password");
    await this.saveSession(record, this.revocation);
  }
  /** Synchronous memory revocation; Promise confirms durable revocation only. */
  lock(): Promise<void> {
    this.revokeMemory();
    return this.commit((previous) => ({
      ...previous,
      session: { epoch: previous.session.epoch + 1, revoked: true },
    })).then(async () => {
      await this.cleanupSession();
    });
  }
  async unlock(userPassword: string): Promise<void> {
    if (this.unlockInProgress)
      throw new Error("Vault unlock is already in progress");
    this.unlockInProgress = true;
    try {
      await this.unlockOperation(userPassword);
    } finally {
      this.unlockInProgress = false;
    }
  }
  private async unlockOperation(userPassword: string): Promise<void> {
    this.ensureReady();
    if (!this.isLocked) throw new Error("Vault is already unlocked");
    const token = this.revocation;
    let password: Uint8Array = new Uint8Array();
    let counter: Uint8Array = new Uint8Array();
    try {
      const record = await this.commit(
        async (previous) => {
          const state = previous.crypto;
          if (!state) throw new Error("Vault have not been signed in");
          password = await VaultService.decryptPassword(
            userPassword,
            Buffer.from(state.userPasswordSalt, "hex"),
            Buffer.from(state.userPasswordMac, "hex"),
            Buffer.from(state.passwordCipher, "hex")
          );
          counter = VaultService.aesDecrypt(
            password,
            Buffer.from(state.aesCounterSalt, "hex"),
            Buffer.from(state.aesCounterCipher, "hex")
          );
          return {
            ...previous,
            session: { ...previous.session, revoked: false },
          };
        },
        () => this.guard(token, false)
      );
      this.guardAfterCommit(token, record, false);
      this.password = password;
      this.aesCounter = counter;
      this.notifySession("unlock");
      await this.saveSession(record, token);
    } finally {
      if (this.password !== password) password.fill(0);
      if (this.aesCounter !== counter) counter.fill(0);
    }
  }
  getVaults(type: string): Vault[] {
    return this.vaultMap.get(type) ?? [];
  }
  getVault = computedFn(
    (type: string, id: string): Vault | undefined =>
      this.vaultMap.get(type)?.find((vault) => vault.id === id),
    { keepAlive: true }
  );
  async addVault(
    type: string,
    insensitive: PlainObject,
    sensitive: PlainObject,
    sections?: (
      previous: VaultTransitionSections,
      id: string
    ) => VaultTransitionSections
  ): Promise<string> {
    this.ensureUnlockAndState();
    canonical(insensitive);
    canonical(sensitive);
    const token = this.revocation;
    const random = new Uint8Array(8);
    crypto.getRandomValues(random);
    const id = Buffer.from(random).toString("hex");
    const encrypted = this.encrypt(sensitive);
    const record = await this.commit(
      (previous) => ({
        ...previous,
        ...(sections
          ? sections(
              {
                selectedVaultId: previous.selectedVaultId,
                migration: previous.migration,
                enabledChains: previous.enabledChains,
              },
              id
            )
          : {}),
        vaultMap: {
          ...previous.vaultMap,
          [type]: [
            ...(previous.vaultMap[type] ?? []),
            JSONUint8Array.wrap({ id, insensitive, sensitive: encrypted }),
          ],
        },
      }),
      () => this.guard(token)
    );
    this.guardAfterCommit(token, record);
    return id;
  }
  /** Import an already validated collection and its identity sections in one generation. */
  async addVaults(
    type: string,
    entries: { insensitive: PlainObject; sensitive: PlainObject }[],
    sections: (
      previous: VaultTransitionSections,
      ids: string[]
    ) => VaultTransitionSections
  ): Promise<string[]> {
    this.ensureUnlockAndState();
    const token = this.revocation;
    const vaults = entries.map(({ insensitive, sensitive }) => {
      canonical(insensitive);
      canonical(sensitive);
      const random = new Uint8Array(8);
      crypto.getRandomValues(random);
      return JSONUint8Array.wrap({
        id: Buffer.from(random).toString("hex"),
        insensitive,
        sensitive: this.encrypt(sensitive),
      });
    });
    const ids = vaults.map((vault) => vault.id);
    const record = await this.commit(
      (previous) => ({
        ...previous,
        ...sections(
          {
            selectedVaultId: previous.selectedVaultId,
            migration: previous.migration,
            enabledChains: previous.enabledChains,
          },
          ids
        ),
        vaultMap: {
          ...previous.vaultMap,
          [type]: [...(previous.vaultMap[type] ?? []), ...vaults],
        },
      }),
      () => this.guard(token)
    );
    this.guardAfterCommit(token, record);
    return ids;
  }
  async setAndMergeInsensitiveToVault(
    type: string,
    id: string,
    insensitive: PlainObject
  ): Promise<void> {
    const delta = JSON.parse(canonical(insensitive));
    await this.patchInsensitiveToVault(type, id, (previous) => ({
      ...previous,
      ...delta,
    }));
  }
  /** Reads the latest metadata inside the operation FIFO; patch returns the complete new metadata. */
  async patchInsensitiveToVault(
    type: string,
    id: string,
    patch: (previous: PlainObject) => PlainObject,
    operationGuard?: () => void
  ): Promise<void> {
    this.ensureUnlockAndState();
    const token = this.revocation;
    const guard = () => {
      this.guard(token);
      operationGuard?.();
    };
    const record = await this.commit((previous) => {
      guard();
      let found = false;
      const vaults = (previous.vaultMap[type] ?? []).map((vault) => {
        if (vault.id !== id) return vault;
        found = true;
        const insensitive = patch(JSON.parse(canonical(vault.insensitive)));
        canonical(insensitive);
        return { ...vault, insensitive };
      });
      if (!found) throw new Error(`There is no vault for ${id}`);
      return {
        ...previous,
        vaultMap: { ...previous.vaultMap, [type]: vaults },
        metadataRevision: previous.metadataRevision + 1,
      };
    }, guard);
    this.guardAfterCommit(token, record);
  }
  /** Public derivation cache is advisory: no durable promise is made by the sync getter. */
  cacheInsensitiveToVault(
    type: string,
    id: string,
    insensitive: PlainObject
  ): void {
    void this.setAndMergeInsensitiveToVault(type, id, insensitive).catch(() =>
      console.warn("Public vault cache was not persisted")
    );
  }
  async upsertSensitiveToVault(
    type: string,
    id: string,
    sensitive: PlainObject
  ): Promise<void> {
    this.ensureUnlockAndState();
    canonical(sensitive);
    const token = this.revocation;
    const record = await this.commit(
      (previous) => {
        let found = false;
        const vaults = (previous.vaultMap[type] ?? []).map((vault) => {
          if (vault.id !== id) return vault;
          found = true;
          const prior = this.decrypt(JSONUint8Array.unwrap(vault.sensitive));
          return {
            ...vault,
            sensitive: JSONUint8Array.wrap(
              this.encrypt({ ...prior, ...sensitive })
            ),
          };
        });
        if (!found) throw new Error(`There is no vault for ${id}`);
        return {
          ...previous,
          vaultMap: { ...previous.vaultMap, [type]: vaults },
        };
      },
      () => this.guard(token)
    );
    this.guardAfterCommit(token, record);
  }
  async removeVault(
    type: string,
    id: string,
    sections?: (
      previous: VaultTransitionSections,
      remainingIds: string[]
    ) => VaultTransitionSections
  ): Promise<void> {
    this.ensureUnlockAndState();
    const token = this.revocation;
    let revoked = false;
    let removed: { type: string; id: string }[] = [];
    const record = await this.commit(
      (previous) => {
        const vaults = previous.vaultMap[type];
        if (!vaults?.some((vault) => vault.id === id))
          throw new Error(`There is no vault for ${id}`);
        const vaultMap = {
          ...previous.vaultMap,
          [type]: vaults.filter((vault) => vault.id !== id),
        };
        const enabledChains = { ...previous.enabledChains };
        delete enabledChains[id];
        const mapping = Object.fromEntries(
          Object.entries(previous.migration.mapping).filter(
            ([, target]) => target !== id
          )
        );
        const last = type === "keyRing" && vaultMap[type].length === 0;
        revoked = last;
        removed = last
          ? Object.entries(previous.vaultMap).flatMap(([type, vaults]) =>
              vaults.map((vault) => ({ type, id: vault.id }))
            )
          : [{ type, id }];
        return {
          ...previous,
          vaultMap: last ? {} : vaultMap,
          crypto: last ? null : previous.crypto,
          selectedVaultId:
            last || previous.selectedVaultId === id
              ? null
              : previous.selectedVaultId,
          enabledChains: last ? {} : enabledChains,
          migration: { ...previous.migration, mapping: last ? {} : mapping },
          session: { epoch: previous.session.epoch + 1, revoked: true },
          ...(sections && !last
            ? sections(
                {
                  selectedVaultId: previous.selectedVaultId,
                  enabledChains,
                  migration: { ...previous.migration, mapping },
                },
                (vaultMap["keyRing"] ?? []).map((vault) => vault.id)
              )
            : {}),
        };
      },
      () => this.guard(token)
    );
    // Every delete revokes restart session; final keyRing delete also destroys current secrets.
    if (revoked) this.revokeMemory();
    else this.notifySession("delete");
    await this.cleanupSession();
    await this.notifyRemoved(record, removed);
  }
  protected encrypt(sensitive: PlainObject): Uint8Array {
    this.ensureUnlockAndState();
    const plaintext = Buffer.from(JSON.stringify(sensitive));
    try {
      return VaultService.aesEncrypt(this.password, this.aesCounter, plaintext);
    } finally {
      plaintext.fill(0);
    }
  }
  decrypt(sensitive: Uint8Array): PlainObject {
    this.ensureUnlockAndState();
    const key = Buffer.from(sensitive).toString("hex");
    const cached = this.decryptedCache.get(key);
    if (cached) return cached;
    const plaintext = VaultService.aesDecrypt(
      this.password,
      this.aesCounter,
      sensitive
    );
    try {
      const decrypted = JSON.parse(Buffer.from(plaintext).toString());
      canonical(decrypted);
      this.decryptedCache.set(key, decrypted);
      return decrypted;
    } finally {
      plaintext.fill(0);
    }
  }
  protected ensureUnlockAndState(): void {
    this.ensureReady();
    if (this.isLocked) throw new Error("Vault is not unlocked");
    if (this.userPasswordSalt.length === 0 || this.aesCounter.length === 0)
      throw new Error("Vault crypto is uninitialized");
  }
  async clearAll(userPassword: string): Promise<void> {
    await this.checkUserPassword(userPassword);
    let removed: { type: string; id: string }[] = [];
    this.revokeMemory();
    const record = await this.commit((previous) => {
      removed = Object.entries(previous.vaultMap).flatMap(([type, vaults]) =>
        vaults.map((vault) => ({ type, id: vault.id }))
      );
      return {
        ...previous,
        vaultMap: {},
        crypto: null,
        selectedVaultId: null,
        enabledChains: {},
        migration: { ...previous.migration, mapping: {} },
        session: { epoch: previous.session.epoch + 1, revoked: true },
      };
    });
    await this.cleanupSession();
    await this.notifyRemoved(record, removed);
  }
  private async notifyRemoved(
    record: Generation,
    removed: { type: string; id: string }[]
  ): Promise<void> {
    const failures: VaultRemovalCallbackFailure[] = [];
    // Snapshot registration so every handler present at commit completion is attempted once per record.
    const handlers = [...this.onVaultRemovedHandlers];
    for (const vault of removed) {
      for (const [handlerIndex, handler] of handlers.entries()) {
        try {
          await handler(vault.type, vault.id);
        } catch (cause) {
          failures.push({
            type: vault.type,
            vaultId: vault.id,
            handlerIndex,
            cause,
          });
        }
      }
    }
    if (failures.length)
      throw new VaultRemovalCallbacksAfterCommitError(
        record.generation,
        failures
      );
  }
  protected static pbkdf2(
    salt: Uint8Array,
    data: Uint8Array
  ): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
      pbkdf2.pbkdf2(data, salt, 4000, 32, "sha256", (err, derivedKey) => {
        if (err) {
          reject(err);
        } else {
          const copied = new Uint8Array(derivedKey);
          derivedKey.fill(0);
          resolve(copied);
        }
      });
    });
  }

  protected static aesEncrypt(
    password: Uint8Array,
    counter: Uint8Array,
    data: Uint8Array
  ): Uint8Array {
    const c = new Counter(0);
    c.setBytes(counter);
    const aesCtr = new AES.ModeOfOperation.ctr(password, c);
    return aesCtr.encrypt(data);
  }

  protected static aesDecrypt(
    password: Uint8Array,
    counter: Uint8Array,
    cipher: Uint8Array
  ): Uint8Array {
    const c = new Counter(0);
    c.setBytes(counter);
    const aesCtr = new AES.ModeOfOperation.ctr(password, c);

    return aesCtr.decrypt(cipher);
  }

  protected static async generatePassword(
    userPassword: string,
    salt: Uint8Array
  ): Promise<{
    cipher: Uint8Array;
    mac: Uint8Array;

    password: Uint8Array;
  }> {
    const password = new Uint8Array(32);
    crypto.getRandomValues(password);

    return {
      ...(await VaultService.encryptPassword(userPassword, salt, password)),
      password,
    };
  }

  protected static async encryptPassword(
    userPassword: string,
    salt: Uint8Array,
    password: Uint8Array
  ): Promise<{
    cipher: Uint8Array;
    mac: Uint8Array;
  }> {
    const derivedKey = await VaultService.pbkdf2(
      salt,
      Buffer.from(userPassword)
    );

    const passwordCipher = VaultService.aesEncrypt(derivedKey, salt, password);
    const macPayload = Buffer.concat([
      derivedKey.slice(derivedKey.length / 2),
      passwordCipher.slice(passwordCipher.length / 2),
    ]);
    try {
      return { cipher: passwordCipher, mac: Hash.sha256(macPayload) };
    } finally {
      derivedKey.fill(0);
      macPayload.fill(0);
    }
  }

  protected static async decryptPassword(
    userPassword: string,
    salt: Uint8Array,
    mac: Uint8Array,
    cipher: Uint8Array
  ): Promise<Uint8Array> {
    const derivedKey = await VaultService.pbkdf2(
      salt,
      Buffer.from(userPassword)
    );

    const macPayload = Buffer.concat([
      derivedKey.slice(derivedKey.length / 2),
      cipher.slice(cipher.length / 2),
    ]);
    try {
      const derivedMac = Hash.sha256(macPayload);
      if (
        Buffer.from(derivedMac).toString("hex") !==
        Buffer.from(mac).toString("hex")
      )
        throw new Error("User password mac unmatched");
      return VaultService.aesDecrypt(derivedKey, salt, cipher);
    } finally {
      derivedKey.fill(0);
      macPayload.fill(0);
    }
  }

  addVaultRemovedHandler(handler: VaultRemovedHandler): () => void {
    this.onVaultRemovedHandlers.push(handler);
    return () => {
      const index = this.onVaultRemovedHandlers.indexOf(handler);
      if (index >= 0) this.onVaultRemovedHandlers.splice(index, 1);
    };
  }
  private sessionOperation(operation: () => Promise<void>): Promise<void> {
    const result = this.sessionTail.then(operation);
    this.sessionTail = result.catch(() => undefined);
    return result;
  }
  private bindings(state: PasswordCryptoState): {
    installationBinding: string;
    cryptoBinding: string;
  } {
    return {
      installationBinding: persistenceHash({
        userPasswordSalt: state.userPasswordSalt,
        aesCounterSalt: state.aesCounterSalt,
      }),
      cryptoBinding: persistenceHash(state),
    };
  }
  private async saveSession(record: Generation, token: number): Promise<void> {
    if (!isServiceWorker()) return;
    await this.sessionOperation(async () => {
      const payload = record.payload;
      this.guardAfterCommit(token, record);
      const state = payload.crypto;
      if (!state || payload.session.revoked) throw new Error("Session revoked");
      const envelope: SessionEnvelope = {
        schema: 1,
        epoch: payload.session.epoch,
        ...this.bindings(state),
        passwordHex: Buffer.from(this.password).toString("hex"),
        aesCounterHex: Buffer.from(this.aesCounter).toString("hex"),
      };
      try {
        await (browser.storage as any).session.set({
          ["vault.session/v1"]: canonical(envelope),
        });
      } catch (_) {
        console.warn(
          "Session caching failed; explicit unlock required after restart"
        );
      }
      this.guardAfterCommit(token, record);
    });
  }
  private async cleanupSession(): Promise<void> {
    if (!isServiceWorker()) return;
    await this.sessionOperation(async () => {
      try {
        await (browser.storage as any).session.remove([
          "vault.session/v1",
          "vault.password",
          "vault.aesCounter",
        ]);
      } catch (_) {
        console.warn(
          "Session cleanup failed; durable revocation rejects stale session"
        );
      }
    });
  }
  async unlockWithSessionPasswordIfPossible(): Promise<void> {
    this.ensureReady();
    if (!this.isLocked || this.unlockInProgress || !isServiceWorker()) return;
    const token = this.revocation;
    const payload = this.payload();
    const state = payload.crypto;
    if (!state || payload.session.revoked) {
      await this.cleanupSession();
      return;
    }
    let password: Uint8Array = new Uint8Array();
    let counter: Uint8Array = new Uint8Array();
    try {
      const values = await (browser.storage as any).session.get(
        "vault.session/v1"
      );
      const bytes = values["vault.session/v1"];
      if (typeof bytes !== "string")
        throw new Error("Missing session envelope");
      const envelope = JSON.parse(bytes) as SessionEnvelope;
      if (
        canonical(envelope) !== bytes ||
        Object.keys(envelope).sort().join(",") !==
          "aesCounterHex,cryptoBinding,epoch,installationBinding,passwordHex,schema" ||
        envelope.schema !== 1 ||
        envelope.epoch !== payload.session.epoch ||
        envelope.installationBinding !==
          this.bindings(state).installationBinding ||
        envelope.cryptoBinding !== this.bindings(state).cryptoBinding ||
        !isHex(envelope.passwordHex, 32) ||
        !isHex(envelope.aesCounterHex, 16)
      )
        throw new Error("Invalid session binding");
      password = Buffer.from(envelope.passwordHex, "hex");
      counter = Buffer.from(envelope.aesCounterHex, "hex");
      if (
        Buffer.from(
          VaultService.aesDecrypt(
            password,
            Buffer.from(state.aesCounterSalt, "hex"),
            Buffer.from(state.aesCounterCipher, "hex")
          )
        ).toString("hex") !== envelope.aesCounterHex
      )
        throw new Error("Invalid session counter");
      this.guard(token, false);
      // Metadata generations may advance, but epoch and complete crypto must still match.
      const current = this.payload();
      if (
        current.session.revoked ||
        current.session.epoch !== envelope.epoch ||
        !current.crypto ||
        persistenceHash(current.crypto) !== envelope.cryptoBinding
      )
        throw new Error("Session changed");
      this.password = password;
      this.aesCounter = counter;
      this.notifySession("restore");
    } catch (_) {
      await this.cleanupSession();
    } finally {
      if (this.password !== password) password.fill(0);
      if (this.aesCounter !== counter) counter.fill(0);
    }
  }
}
