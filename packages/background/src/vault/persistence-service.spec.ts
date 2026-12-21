import { VaultService } from "./service";
import { KeyRingService } from "../keyring/service";
import { MemoryKVStore } from "@keplr-wallet/common";
import { ACTIVE_KEY, CANDIDATE_PREFIX } from "./persistence";
import { webcrypto } from "crypto";
if (!globalThis.crypto)
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
class FaultStore extends MemoryKVStore {
  fault?: (edge: string, key: string) => void | Promise<void>;
  override async get<T = unknown>(key: string): Promise<T | undefined> {
    await this.fault?.("get", key);
    return super.get<T>(key);
  }
  override async set<T = unknown>(key: string, value: T | null): Promise<void> {
    await this.fault?.("before", key);
    await super.set(key, value);
    await this.fault?.("after", key);
  }
}
const setup = async () => {
  const store = new FaultStore("vault");
  const service = new VaultService(store);
  await service.init();
  await service.signUp("public-password");
  return { store, service };
};
const reopen = async (store: FaultStore) => {
  const service = new VaultService(store);
  await service.init();
  return service;
};
const idFor = (service: VaultService, type = "keyRing") =>
  service.addVault(
    type,
    {
      keyRingType: "mnemonic",
      keyRingName: "public wallet",
      coinType: 1815,
      account: 2,
    },
    { mnemonic: "public synthetic secret" }
  );
const failOnce = (
  store: FaultStore,
  edge: string,
  match: (key: string) => boolean
) => {
  let failed = false;
  store.fault = (at, key) => {
    if (!failed && at === edge && match(key)) {
      failed = true;
      throw new Error("injected");
    }
  };
};
it("signup rejection preserves unsigned state and retries without mixed crypto", async () => {
  const store = new FaultStore("vault");
  const service = new VaultService(store);
  await service.init();
  failOnce(store, "before", (key) => key === ACTIVE_KEY);
  await expect(service.signUp("public-password")).rejects.toThrow();
  expect(service.isSignedUp).toBe(false);
  expect(service.isLocked).toBe(true);
  store.fault = undefined;
  const restored = await reopen(store);
  expect(restored.isSignedUp).toBe(false);
  await restored.signUp("public-new");
});
it("acknowledged create rename sensitive upsert preserves stable ID and ciphertext through cold reopen", async () => {
  const { store, service } = await setup();
  const id = await idFor(service);
  await service.setAndMergeInsensitiveToVault("keyRing", id, {
    keyRingName: "renamed",
  });
  await service.upsertSensitiveToVault("keyRing", id, {
    credential: "public-credential",
  });
  const restored = await reopen(store);
  await restored.unlock("public-password");
  expect(restored.getVault("keyRing", id)!.insensitive).toMatchObject({
    keyRingName: "renamed",
    coinType: 1815,
    account: 2,
  });
  expect(restored.decrypt(restored.getVault("keyRing", id)!.sensitive)).toEqual(
    { mnemonic: "public synthetic secret", credential: "public-credential" }
  );
  expect(JSON.stringify(await store.get(ACTIVE_KEY))).not.toContain(
    "public-credential"
  );
  for (const key of await store.listKeys())
    expect(JSON.stringify(await store.get(key))).not.toContain(
      "public-credential"
    );
});
it("actual vault publication waits for native candidate acknowledgement", async () => {
  const { store, service } = await setup();
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  store.fault = async (edge, key) => {
    if (edge === "before" && key.startsWith(CANDIDATE_PREFIX)) {
      reached();
      await held;
    }
  };
  const create = idFor(service);
  await ready;
  expect(service.getVaults("keyRing")).toHaveLength(0);
  release();
  await create;
  expect(service.getVaults("keyRing")).toHaveLength(1);
});
for (const edge of [
  "candidate-before",
  "candidate-after",
  "candidate-get",
  "pointer-before",
  "pointer-after",
  "pointer-get",
]) {
  it(`${edge} password fault reopens exactly previous or new generation`, async () => {
    const { store, service } = await setup();
    const id = await idFor(service);
    const pointer = JSON.parse((await store.get<string>(ACTIVE_KEY))!);
    let fired = false;
    store.fault = (at, key) => {
      const match =
        edge === "candidate-before"
          ? at === "before" && key.startsWith(CANDIDATE_PREFIX)
          : edge === "candidate-after"
          ? at === "after" && key.startsWith(CANDIDATE_PREFIX)
          : edge === "candidate-get"
          ? at === "get" &&
            key.startsWith(CANDIDATE_PREFIX) &&
            key !== pointer.key
          : edge === "pointer-before"
          ? at === "before" && key === ACTIVE_KEY
          : edge === "pointer-after"
          ? at === "after" && key === ACTIVE_KEY
          : at === "get" && key === ACTIVE_KEY && fired;
      if (edge === "pointer-get" && at === "after" && key === ACTIVE_KEY) {
        fired = true;
        return;
      }
      if (match && (edge === "pointer-get" || !fired)) {
        fired = true;
        if (edge === "pointer-get") store.fault = undefined;
        throw new Error("injected");
      }
    };
    const committed = edge === "pointer-after" || edge === "pointer-get";
    const change = service.changeUserPassword("public-password", "public-new");
    if (committed) await change;
    else await expect(change).rejects.toThrow();
    store.fault = undefined;
    const restored = await reopen(store);
    await expect(
      restored.unlock(committed ? "public-password" : "public-new")
    ).rejects.toThrow();
    await restored.unlock(committed ? "public-new" : "public-password");
    expect(
      restored.decrypt(restored.getVault("keyRing", id)!.sensitive)
    ).toEqual({ mnemonic: "public synthetic secret" });
  });
}
it("rejected metadata/upsert/delete never publish; FIFO parallel mutations retain all records", async () => {
  const { store, service } = await setup();
  const id = await idFor(service);
  for (const operation of [
    () =>
      service.setAndMergeInsensitiveToVault("keyRing", id, {
        keyRingName: "rejected",
      }),
    () => service.upsertSensitiveToVault("keyRing", id, { secret: "rejected" }),
    () => service.removeVault("keyRing", id),
  ]) {
    failOnce(store, "before", (key) => key === ACTIVE_KEY);
    await expect(operation()).rejects.toThrow();
    expect(service.getVault("keyRing", id)!.insensitive["keyRingName"]).toBe(
      "public wallet"
    );
    store.fault = undefined;
  }
  await Promise.all(Array.from({ length: 8 }, () => idFor(service)));
  const restored = await reopen(store);
  expect(restored.getVaults("keyRing")).toHaveLength(9);
});
it("lock before candidate verification synchronously revokes and cannot revive after KDF/commit", async () => {
  const { store, service } = await setup();
  let reached!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((r) => {
    reached = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  let first = true;
  store.fault = async (edge, key) => {
    if (first && edge === "after" && key.startsWith(CANDIDATE_PREFIX)) {
      first = false;
      reached();
      await held;
    }
  };
  const change = service.changeUserPassword("public-password", "public-new");
  const rejection = expect(change).rejects.toThrow("revoked");
  await ready;
  const lock = service.lock();
  expect(service.isLocked).toBe(true);
  release();
  await rejection;
  await lock;
  const restored = await reopen(store);
  await expect(restored.unlock("public-new")).rejects.toThrow();
  await restored.unlock("public-password");
});
it("lock after pointer dispatch preserves committed password but never revives grants", async () => {
  const { store, service } = await setup();
  let reached!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((r) => {
    reached = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  let first = true;
  store.fault = async (edge, key) => {
    if (first && edge === "after" && key === ACTIVE_KEY) {
      first = false;
      reached();
      await held;
    }
  };
  const change = service.changeUserPassword("public-password", "public-new");
  const rejection = expect(change).rejects.toThrow("revoked");
  await ready;
  const lock = service.lock();
  expect(service.isLocked).toBe(true);
  release();
  await rejection;
  await lock;
  expect(service.isLocked).toBe(true);
  const restored = await reopen(store);
  await expect(restored.unlock("public-password")).rejects.toThrow();
  await restored.unlock("public-new");
});
it("failed durable lock never acknowledges; memory remains locked and retry revokes", async () => {
  const { store, service } = await setup();
  failOnce(store, "before", (key) => key === ACTIVE_KEY);
  await expect(service.lock()).rejects.toThrow();
  expect(service.isLocked).toBe(true);
  store.fault = undefined;
  await service.lock();
});
it("clearAll and final keyRing delete are authoritative tombstones, never reimport old upstream keys", async () => {
  for (const clear of [true, false]) {
    const { store, service } = await setup();
    const id = await idFor(service);
    await idFor(service, "credentials");
    if (clear) await service.clearAll("public-password");
    else await service.removeVault("keyRing", id);
    await store.set("vaultMap", {
      keyRing: [{ id: "old", insensitive: {}, sensitive: "__uint8array__00" }],
    });
    const restored = await reopen(store);
    expect(restored.isSignedUp).toBe(false);
    expect(restored.getVaults("keyRing")).toHaveLength(0);
    expect(restored.getVaults("credentials")).toHaveLength(0);
  }
});
it("read rejection and malformed upstream crypto preserve bytes without readiness", async () => {
  const store = new FaultStore("vault");
  await store.set("passwordCipher", "00");
  const service = new VaultService(store);
  await expect(service.init()).rejects.toThrow("Torn");
  expect(await store.get("passwordCipher")).toBe("00");
  await expect(service.signUp("x")).rejects.toThrow("not ready");
  store.fault = () => {
    throw new Error("read rejected");
  };
  await expect(service.init()).rejects.toThrow("read rejected");
});
describe("actual VaultService session API with synthetic browser transport", () => {
  let session: Record<string, string>;
  let failCleanup: boolean;
  let originalSelf: unknown;
  let originalScope: unknown;
  let originalBrowser: unknown;
  beforeEach(() => {
    session = {};
    failCleanup = false;
    originalSelf = (globalThis as any).self;
    originalScope = (globalThis as any).ServiceWorkerGlobalScope;
    originalBrowser = (globalThis as any).browser;
    class Scope {}
    (globalThis as any).ServiceWorkerGlobalScope = Scope;
    (globalThis as any).self = new Scope();
    (globalThis as any).browser = {
      storage: {
        session: {
          get: async (key: string) => ({ [key]: session[key] }),
          set: async (items: Record<string, string>) => {
            Object.assign(session, items);
          },
          remove: async (keys: string[]) => {
            if (failCleanup) throw new Error("cleanup rejected");
            for (const key of keys) delete session[key];
          },
        },
      },
    };
  });
  afterEach(() => {
    (globalThis as any).self = originalSelf;
    (globalThis as any).ServiceWorkerGlobalScope = originalScope;
    (globalThis as any).browser = originalBrowser;
  });
  it("matching full five-field binding restores after metadata generation", async () => {
    const { store, service } = await setup();
    const id = await idFor(service);
    await service.setAndMergeInsensitiveToVault("keyRing", id, {
      name: "metadata",
    });
    const restored = await reopen(store);
    await restored.unlockWithSessionPasswordIfPossible();
    expect(restored.isLocked).toBe(false);
    const envelope = JSON.parse(session["vault.session/v1"]);
    expect(Object.keys(envelope).sort()).toEqual([
      "aesCounterHex",
      "cryptoBinding",
      "epoch",
      "installationBinding",
      "passwordHex",
      "schema",
    ]);
  });
  it("cleanup failure after verified durable lock cannot restore stale material", async () => {
    const { store, service } = await setup();
    failCleanup = true;
    await expect(service.lock()).resolves.toBeUndefined();
    expect(session["vault.session/v1"]).toBeDefined();
    const restored = await reopen(store);
    await restored.unlockWithSessionPasswordIfPossible();
    expect(restored.isLocked).toBe(true);
  });
  it("legacy fields, altered binding, wrong epoch and malformed hex never authorize restore", async () => {
    const { store } = await setup();
    const original = session["vault.session/v1"];
    for (const field of [
      "epoch",
      "cryptoBinding",
      "installationBinding",
      "passwordHex",
    ]) {
      const envelope = JSON.parse(original);
      envelope[field] = field === "epoch" ? envelope.epoch + 1 : "00";
      session["vault.session/v1"] = JSON.stringify(envelope);
      const restored = await reopen(store);
      await restored.unlockWithSessionPasswordIfPossible();
      expect(restored.isLocked).toBe(true);
    }
    session = {
      "vault.password": "11".repeat(32),
      "vault.aesCounter": "22".repeat(16),
    };
    const restored = await reopen(store);
    await restored.unlockWithSessionPasswordIfPossible();
    expect(restored.isLocked).toBe(true);
    expect(session).toEqual({});
  });
  it("password commit invalidates previous envelope even if session cleanup/write fails", async () => {
    const { store, service } = await setup();
    const original = session["vault.session/v1"];
    await service.changeUserPassword("public-password", "public-new");
    session["vault.session/v1"] = original;
    failCleanup = true;
    const restored = await reopen(store);
    await restored.unlockWithSessionPasswordIfPossible();
    expect(restored.isLocked).toBe(true);
    await expect(restored.unlock("public-password")).rejects.toThrow();
    await restored.unlock("public-new");
  });
  it("delayed session write cannot revive after synchronous lock", async () => {
    const { store, service } = await setup();
    await service.lock();
    let reached!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((r) => {
      reached = r;
    });
    const held = new Promise<void>((r) => {
      release = r;
    });
    (globalThis as any).browser.storage.session.set = async (
      items: Record<string, string>
    ) => {
      reached();
      await held;
      Object.assign(session, items);
    };
    const unlock = service.unlock("public-password");
    const rejected = expect(unlock).rejects.toThrow("revoked");
    await ready;
    const lock = service.lock();
    expect(service.isLocked).toBe(true);
    release();
    await rejected;
    await lock;
    const restored = await reopen(store);
    await restored.unlockWithSessionPasswordIfPossible();
    expect(restored.isLocked).toBe(true);
  });
});

it("initial coherent U import retains all bytes, metadata, selection and enabled chain identifiers", async () => {
  const { store, service } = await setup();
  const id = await idFor(service);
  const pointer = JSON.parse((await store.get<string>(ACTIVE_KEY))!);
  const record = JSON.parse((await store.get<string>(pointer.key))!);
  const upstream = new FaultStore("vault");
  for (const [key, value] of Object.entries(record.payload.crypto))
    await upstream.set(key, value);
  await upstream.set("vaultMap", record.payload.vaultMap);
  const upgraded = new VaultService(upstream, async () => ({
    selectedVaultId: id,
    enabledChains: { [id]: ["fetchhub"] },
    migration: { version: 1, complete: false, mapping: {} },
  }));
  await upgraded.init();
  await upgraded.unlock("public-password");
  expect(upgraded.persistenceSections.selectedVaultId).toBe(id);
  expect(upgraded.persistenceSections.enabledChains).toEqual({
    [id]: ["fetchhub"],
  });
  expect(await upstream.get("passwordCipher")).toBe(
    record.payload.crypto.passwordCipher
  );
  const restored = await reopen(upstream);
  expect(restored.persistenceSections.selectedVaultId).toBe(id);
});
it("invalid cross-domain candidate/undefined input cannot dispatch or publish", async () => {
  const { store, service } = await setup();
  const before = await store.get(ACTIVE_KEY);
  await expect(
    service.addVault("keyRing", { bad: undefined }, {})
  ).rejects.toThrow();
  await expect(
    service.updatePersistenceSections((previous) => ({
      ...previous,
      selectedVaultId: "missing",
    }))
  ).rejects.toThrow();
  expect(await store.get(ACTIVE_KEY)).toBe(before);
});

it("ephemeral KDF buffers are zeroed on success and rejection without changing ciphertext algorithm", async () => {
  class CryptoProbe extends VaultService {
    static wrap(password: string, salt: Uint8Array, key: Uint8Array) {
      return this.encryptPassword(password, salt, key);
    }
    static unwrap(
      password: string,
      salt: Uint8Array,
      mac: Uint8Array,
      cipher: Uint8Array
    ) {
      return this.decryptPassword(password, salt, mac, cipher);
    }
  }
  const keys: Uint8Array[] = [];
  const original = Reflect.get(VaultService, "pbkdf2") as (
    salt: Uint8Array,
    data: Uint8Array
  ) => Promise<Uint8Array>;
  const probe = jest
    .spyOn(VaultService as any, "pbkdf2")
    .mockImplementation(async (...args: unknown[]) => {
      const key = await original(args[0] as Uint8Array, args[1] as Uint8Array);
      keys.push(key);
      return key;
    });
  try {
    const salt = new Uint8Array(16).fill(4);
    const key = new Uint8Array(32).fill(7);
    const encrypted = await CryptoProbe.wrap("public", salt, key);
    expect(
      await CryptoProbe.unwrap("public", salt, encrypted.mac, encrypted.cipher)
    ).toEqual(key);
    await expect(
      CryptoProbe.unwrap("wrong", salt, encrypted.mac, encrypted.cipher)
    ).rejects.toThrow();
    expect(keys).toHaveLength(3);
    for (const key of keys) expect([...key]).toEqual(Array(32).fill(0));
    expect(key).toEqual(new Uint8Array(32).fill(7));
  } finally {
    probe.mockRestore();
  }
});
it("concurrent and repeated unlock reject without a second session publication", async () => {
  const { store, service } = await setup();
  await service.lock();
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let first = true;
  store.fault = async (edge, key) => {
    if (first && edge === "before" && key.startsWith(CANDIDATE_PREFIX)) {
      first = false;
      reached();
      await held;
    }
  };
  const unlock = service.unlock("public-password");
  await ready;
  await expect(service.unlock("public-password")).rejects.toThrow(
    "already in progress"
  );
  release();
  await unlock;
  await expect(service.unlock("public-password")).rejects.toThrow(
    "already unlocked"
  );
});
it("password transition revokes old queued metadata and active verification", async () => {
  const { store, service } = await setup();
  const id = await idFor(service);
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let first = true;
  store.fault = async (edge, key) => {
    if (first && edge === "after" && key.startsWith(CANDIDATE_PREFIX)) {
      first = false;
      reached();
      await held;
    }
  };
  const change = service.changeUserPassword("public-password", "public-new");
  await ready;
  const rename = service.setAndMergeInsensitiveToVault("keyRing", id, {
    keyRingName: "stale rename",
  });
  const rejected = expect(rename).rejects.toThrow("revoked");
  release();
  await change;
  await rejected;
  expect(service.getVault("keyRing", id)!.insensitive["keyRingName"]).toBe(
    "public wallet"
  );
  await expect(service.checkUserPassword("public-password")).rejects.toThrow();
  await service.checkUserPassword("public-new");
});

it("temporary decrypted keys and abandoned signup/unlock secrets are zeroed", async () => {
  const { store, service } = await setup();
  const keys: Uint8Array[] = [];
  const original = Reflect.get(VaultService, "decryptPassword");
  const spy = jest
    .spyOn(VaultService as any, "decryptPassword")
    .mockImplementation(async (...args: unknown[]) => {
      const key = await original.apply(VaultService, args);
      keys.push(key);
      return key;
    });
  try {
    await service.checkUserPassword("public-password");
    expect([...keys[0]]).toEqual(Array(32).fill(0));
    await service.changeUserPassword("public-password", "public-new");
    expect([...keys[1]]).toEqual(Array(32).fill(0));
    await service.lock();
    failOnce(store, "before", (key) => key === ACTIVE_KEY);
    await expect(service.unlock("public-new")).rejects.toThrow();
    expect([...keys[2]]).toEqual(Array(32).fill(0));
    expect(service.isLocked).toBe(true);
    store.fault = undefined;
    await service.unlock("public-new");
    expect(keys[3].some((byte) => byte !== 0)).toBe(true);
    await service.lock();
    expect([...keys[3]]).toEqual(Array(32).fill(0));
  } finally {
    spy.mockRestore();
  }
  const unsigned = new VaultService(new FaultStore("unsigned"));
  await unsigned.init();
  const generated: Uint8Array[] = [];
  const generate = Reflect.get(VaultService, "generatePassword");
  const generateSpy = jest
    .spyOn(VaultService as any, "generatePassword")
    .mockImplementation(async (...args: unknown[]) => {
      const result = await generate.apply(VaultService, args);
      generated.push(result.password);
      return result;
    });
  const unsignedStore = Reflect.get(unsigned, "kvStore") as FaultStore;
  try {
    failOnce(unsignedStore, "before", (key) => key === ACTIVE_KEY);
    await expect(unsigned.signUp("public-password")).rejects.toThrow();
    expect([...generated[0]]).toEqual(Array(32).fill(0));
  } finally {
    generateSpy.mockRestore();
  }
});

it("actual KeyRing export includes only wallet records and verifies current password", async () => {
  const { store, service } = await setup();
  const wallet = await idFor(service);
  await service.addVault(
    "credential",
    { scope: "public-chain" },
    { projectId: "excluded credential" }
  );
  const keyRing = new KeyRingService(
    store,
    undefined as any,
    undefined as any,
    undefined as any,
    undefined as any,
    undefined as any,
    service,
    undefined as any,
    undefined as any,
    []
  );
  const exported = await keyRing.exportKeyRingVaults("public-password");
  expect(exported).toHaveLength(1);
  expect(exported[0].id).toBe(wallet);
  expect(exported[0].sensitive).toBe("public synthetic secret");
  expect(JSON.stringify(exported)).not.toContain("excluded credential");
  await service.changeUserPassword("public-password", "public-new");
  await expect(
    keyRing.exportKeyRingVaults("public-password")
  ).rejects.toThrow();
  expect((await keyRing.exportKeyRingVaults("public-new"))[0].id).toBe(wallet);
});

it("ordered add delete add retains each current ciphertext and last delete revokes pending add", async () => {
  const { store, service } = await setup();
  const original = await idFor(service);
  let release!: () => void;
  let entered!: () => void;
  let held = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let once = false;
  store.fault = async (edge, key) => {
    if (!once && edge === "before" && key.startsWith(CANDIDATE_PREFIX)) {
      once = true;
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
  };
  const add1 = idFor(service);
  await held;
  const deletion = service.removeVault("keyRing", original);
  const add2 = idFor(service);
  expect(service.getVaults("keyRing")).toHaveLength(1);
  release();
  const first = await add1;
  await deletion;
  const second = await add2;
  expect(service.getVaults("keyRing").map((v) => v.id)).toEqual([
    first,
    second,
  ]);
  const cold = await reopen(store);
  // Read-only cold recovery; a second writer unlock would correctly invalidate the first owner.
  expect(cold.getVaults("keyRing").map((v) => v.id)).toEqual([first, second]);
  await service.removeVault("keyRing", first);
  once = false;
  held = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const finalDelete = service.removeVault("keyRing", second);
  await held;
  const lateAdd = idFor(service);
  // Candidate validation runs before pointer guard: the latest unsigned tombstone rejects resurrection.
  const rejected = expect(lateAdd).rejects.toThrow(
    "Invalid unsigned tombstone"
  );
  release();
  await finalDelete;
  const tombstonePointer = await store.get(ACTIVE_KEY);
  await rejected;
  expect(await store.get(ACTIVE_KEY)).toBe(tombstonePointer);
  const tombstone = await reopen(store);
  expect(tombstone.isSignedUp).toBe(false);
  expect(tombstone.isLocked).toBe(true);
  expect(tombstone.getVaults("keyRing")).toHaveLength(0);
  expect(service.isSignedUp).toBe(false);
  expect(service.getVaults("keyRing")).toHaveLength(0);
});
