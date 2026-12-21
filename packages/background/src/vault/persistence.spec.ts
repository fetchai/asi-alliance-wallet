import {
  ACTIVE_KEY,
  canonical,
  CANDIDATE_PREFIX,
  PersistenceBackend,
  PersistencePayload,
  VaultPersistence,
  persistenceBackend,
} from "./persistence";
import { MemoryKVStore } from "@keplr-wallet/common";
import { webcrypto } from "crypto";
if (!globalThis.crypto)
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });

const empty = (): PersistencePayload => ({
  vaultMap: {},
  crypto: null,
  selectedVaultId: null,
  migration: { version: 1, complete: false, mapping: {} },
  enabledChains: {},
  session: { epoch: 0, revoked: true },
  metadataRevision: 0,
});
class Backend implements PersistenceBackend {
  values = new Map<string, string>();
  fault?: (kind: string, key: string) => void | Promise<void>;
  async read(key: string) {
    await this.fault?.("read", key);
    return this.values.get(key);
  }
  async write(key: string, value: string) {
    await this.fault?.("write", key);
    this.values.set(key, value);
    await this.fault?.("after", key);
  }
  async remove(key: string) {
    await this.fault?.("remove", key);
    this.values.delete(key);
  }
  async listOwnKeys() {
    await this.fault?.("list", "");
    return [...this.values.keys()];
  }
}
const open = async (backend: Backend) => {
  const p = new VaultPersistence(backend);
  await p.init();
  return p;
};
it("canonical rejects unsupported values and normalizes key order", () => {
  expect(canonical({ z: 1, a: true })).toBe('{"a":true,"z":1}');
  for (const value of [undefined, NaN, new Date(), { field: undefined }])
    expect(() => canonical(value)).toThrow();
});
it("actual MemoryKV capability physically removes only own keys", async () => {
  const store = new MemoryKVStore("vault");
  const backend = persistenceBackend(store);
  const key = `${CANDIDATE_PREFIX}0-${"a".repeat(32)}`;
  await store.set("other", "untouched");
  await backend.write(key, "candidate");
  expect(await backend.listOwnKeys()).toEqual([key]);
  await backend.remove(key);
  expect(await store.get(key)).toBeUndefined();
  expect(await store.get("other")).toBe("untouched");
  await expect(backend.remove(ACTIVE_KEY)).rejects.toThrow();
  await expect(backend.remove("../other")).rejects.toThrow();
});
it("no publication before candidate and pointer readback, FIFO patches preserve every mutation", async () => {
  const backend = new Backend();
  const p = await open(backend);
  await p.commit(empty);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  backend.fault = async (kind, key) => {
    if (kind === "write" && key.startsWith(CANDIDATE_PREFIX)) {
      reached();
      await hold;
    }
  };
  const a = p.commit((prev) => ({
    ...prev!,
    metadataRevision: prev!.metadataRevision + 1,
  }));
  const b = p.commit((prev) => ({
    ...prev!,
    metadataRevision: prev!.metadataRevision + 1,
  }));
  await ready;
  expect(p.snapshot()!.generation).toBe(0);
  release();
  await Promise.all([a, b]);
  const reopened = await open(backend);
  expect(reopened.snapshot()!.payload.metadataRevision).toBe(2);
  expect(reopened.snapshot()!.generation).toBe(2);
});
for (const edge of [
  "candidate-write",
  "candidate-read",
  "pointer-before",
  "pointer-after",
  "pointer-read",
]) {
  it(`${edge} resolves previous or committed coherent generation`, async () => {
    const backend = new Backend();
    const p = await open(backend);
    await p.commit(empty);
    let fired = false;
    backend.fault = (kind, key) => {
      const match =
        edge === "candidate-write"
          ? kind === "write" && key.startsWith(CANDIDATE_PREFIX)
          : edge === "candidate-read"
          ? kind === "read" &&
            key.startsWith(CANDIDATE_PREFIX) &&
            !key.startsWith(`${CANDIDATE_PREFIX}0-`)
          : edge === "pointer-before"
          ? kind === "write" && key === ACTIVE_KEY
          : edge === "pointer-after"
          ? kind === "after" && key === ACTIVE_KEY
          : kind === "read" &&
            key === ACTIVE_KEY &&
            backend.values.get(ACTIVE_KEY)?.includes('"generation":1');
      if (match && !fired) {
        fired = true;
        throw new Error("injected");
      }
    };
    const promise = p.commit((prev) => ({ ...prev!, metadataRevision: 1 }));
    if (edge === "pointer-after" || edge === "pointer-read")
      await expect(promise).resolves.toMatchObject({ generation: 1 });
    else await expect(promise).rejects.toThrow();
    backend.fault = undefined;
    const reopened = await open(backend);
    expect(reopened.snapshot()!.payload.metadataRevision).toBe(
      edge === "pointer-after" || edge === "pointer-read" ? 1 : 0
    );
    await p.commit((prev) => ({
      ...prev!,
      metadataRevision: prev!.metadataRevision + 1,
    }));
  });
}
it("unreadable ambiguous pointer blocks subsequent mutations until explicit recovery", async () => {
  const backend = new Backend();
  const p = await open(backend);
  await p.commit(empty);
  let wrote = false;
  backend.fault = (kind, key) => {
    if (key === ACTIVE_KEY && kind === "after") {
      wrote = true;
      throw new Error("lost callback");
    }
    if (wrote && kind === "read") throw new Error("offline");
  };
  await expect(
    p.commit((prev) => ({ ...prev!, metadataRevision: 1 }))
  ).rejects.toThrow("recovery required");
  await expect(p.commit(empty)).rejects.toThrow("recovery required");
  backend.fault = undefined;
  await p.init();
  expect(p.snapshot()!.payload.metadataRevision).toBe(1);
});
it("corrupt active, read rejection, and orphan candidate preserve bytes and fail closed", async () => {
  const backend = new Backend();
  const p = await open(backend);
  const record = await p.commit(empty);
  const pointer = JSON.parse(backend.values.get(ACTIVE_KEY)!);
  backend.values.set(pointer.key, "corrupt");
  const bytes = [...backend.values];
  await expect(open(backend)).rejects.toThrow();
  expect([...backend.values]).toEqual(bytes);
  backend.values.set(pointer.key, canonical(record));
  backend.fault = () => {
    throw new Error("read failed");
  };
  await expect(open(backend)).rejects.toThrow("read failed");
  backend.fault = undefined;
  backend.values.set(`${CANDIDATE_PREFIX}99-${"b".repeat(32)}`, "orphan");
  expect((await open(backend)).snapshot()!.generation).toBe(0);
});
it("cleanup failure cannot undo commit; GC retains active and previous and ignores foreign keys", async () => {
  const backend = new Backend();
  const p = await open(backend);
  await p.commit(empty);
  await p.commit(empty);
  backend.values.set("foreign", "keep");
  backend.fault = (kind) => {
    if (kind === "remove") throw new Error("remove failed");
  };
  await expect(p.commit(empty)).resolves.toMatchObject({ generation: 2 });
  backend.fault = undefined;
  await p.commit(empty);
  expect(backend.values.get("foreign")).toBe("keep");
  expect(
    [...backend.values.keys()].filter((key) => key.startsWith(CANDIDATE_PREFIX))
  ).toHaveLength(2);
});
it("rejects duplicate IDs, invalid bindings, ciphertext, unsigned data and unknown fields before any write", async () => {
  const backend = new Backend();
  const p = await open(backend);
  for (const payload of [
    { ...empty(), selectedVaultId: "missing" },
    { ...empty(), extra: true },
    { ...empty(), session: { epoch: -1, revoked: true } },
    {
      ...empty(),
      vaultMap: { keyRing: [{ id: "x", insensitive: {}, sensitive: "bad" }] },
    },
  ]) {
    await expect(
      p.commit(() => payload as PersistencePayload)
    ).rejects.toThrow();
    expect(backend.values.size).toBe(0);
  }
});
it("late guard before pointer prevents dispatch and preserves previous generation", async () => {
  const backend = new Backend();
  const p = await open(backend);
  await p.commit(empty);
  let calls = 0;
  await expect(
    p.commit(
      (prev) => ({ ...prev!, metadataRevision: 1 }),
      () => {
        if (++calls === 2) throw new Error("revoked");
      }
    )
  ).rejects.toThrow("revoked");
  expect((await open(backend)).snapshot()!.generation).toBe(0);
});
it("unsupported cleanup backend and Prefix delegation are rejected before mutation", async () => {
  const { PrefixKVStore } = await import("@keplr-wallet/common");
  const unsupported = {
    prefix: () => "vault",
    get: async <T>() => undefined as T | undefined,
    set: async () => undefined,
  };
  expect(() => persistenceBackend(unsupported)).toThrow("requires physical");
  expect(() =>
    persistenceBackend(new PrefixKVStore(unsupported, "vault"))
  ).toThrow("requires physical");
  const root = new MemoryKVStore("root");
  const scoped = new PrefixKVStore(root, "vault");
  const backend = persistenceBackend(scoped);
  const key = `${CANDIDATE_PREFIX}0-${"c".repeat(32)}`;
  await root.set(`foreign/${key}`, "foreign");
  await backend.write(key, "own");
  expect(await backend.listOwnKeys()).toEqual([key]);
  await backend.remove(key);
  expect(await root.get(`foreign/${key}`)).toBe("foreign");
});
