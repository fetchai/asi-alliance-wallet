import { MemoryKVStore } from "@keplr-wallet/common";
import {
  PublicAddressCache,
  PublicAddressIdentity,
} from "./public-address-cache";
const identity: PublicAddressIdentity = {
  vaultId: "A",
  chainId: "cardano-preview",
  account: 7,
  derivationVersion: 1,
  keyType: "mnemonic",
  capability: "supported",
};
const key = { bech32Address: "addr_test_public", ethereumHexAddress: "" };
function setup() {
  const storage = new MemoryKVStore(`public-address-cache-${Math.random()}`);
  return { storage, cache: new PublicAddressCache(storage) };
}
test("retained failure preserves successful identity/address and never becomes ready on rehydrate", async () => {
  const { storage, cache } = setup();
  cache.record(identity, key);
  cache.fail(identity);
  await cache.flush();
  expect(cache.get(identity)).toMatchObject({
    ...key,
    state: "stale",
    error: "unavailable",
  });
  const fresh = new PublicAddressCache(storage);
  await fresh.hydrate();
  expect(fresh.get(identity)?.state).toBe("stale");
  expect(fresh.get({ ...identity, account: 8 })).toBeUndefined();
  expect(
    fresh.get({ ...identity, chainId: "cardano-preprod" })
  ).toBeUndefined();
});
test("persistence accepts only whitelisted public fields and rejects malformed blobs", async () => {
  const { storage, cache } = setup();
  await storage.set("public-address-projection:v1", [
    {
      ...identity,
      ...key,
      state: "ready",
      password: "DO-NOT-COPY",
      sensitive: [1, 2, 3],
    },
    null,
    { vaultId: "other" },
  ]);
  await cache.hydrate();
  cache.fail(identity);
  await cache.flush();
  const persisted = JSON.stringify(
    await storage.get("public-address-projection:v1")
  );
  expect(persisted).not.toMatch(
    /password|sensitive|DO-NOT-COPY|cipher|session|guard/
  );
  expect(cache.get(identity)).toMatchObject({ state: "stale" });
});
test("selective tombstone fences late writes without evicting retained entries", async () => {
  const { storage, cache } = setup();
  const second = { ...identity, vaultId: "B" };
  cache.record(identity, key);
  cache.record(second, { ...key, bech32Address: "addr_B" });
  await cache.flush();
  cache.remove("B");
  cache.record(second, key);
  await cache.flush();
  expect(cache.get(identity)?.bech32Address).toBe(key.bech32Address);
  expect(cache.get(second)).toBeUndefined();
  expect(await storage.get("public-address-projection:v1")).toEqual([
    expect.objectContaining({ vaultId: "A" }),
  ]);
});
test("unavailable persistence preserves memory and a subsequent write repairs without global deletion", async () => {
  const { storage, cache } = setup();
  const spy = jest
    .spyOn(storage, "set")
    .mockRejectedValueOnce(new Error("storage unavailable"));
  cache.record(identity, key);
  await cache.flush();
  expect(cache.needsRepair).toBe(true);
  expect(cache.get(identity)?.bech32Address).toBe(key.bech32Address);
  cache.record({ ...identity, vaultId: "B" }, key);
  await cache.flush();
  expect(cache.needsRepair).toBe(false);
  expect(await storage.get("public-address-projection:v1")).toHaveLength(2);
  spy.mockRestore();
});
test("actual storage ownership lasts until completion and newest session cleanup wins", async () => {
  const { storage, cache } = setup();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((r) => {
    entered = r;
  });
  const blocked = new Promise<void>((r) => {
    release = r;
  });
  const original = storage.set.bind(storage);
  let calls = 0;
  jest.spyOn(storage, "set").mockImplementation(async (k, v) => {
    if (++calls === 1) {
      entered();
      await blocked;
    }
    await original(k, v);
  });
  cache.record(identity, key);
  await started;
  cache.invalidateSession();
  expect(calls).toBe(1);
  expect(cache.get(identity)).toBeUndefined();
  release();
  await cache.flush();
  expect(await storage.get("public-address-projection:v1")).toEqual([]);
});
test("stale hydration cannot resurrect deleted identity or overwrite fresh derivation", async () => {
  const { storage, cache } = setup();
  let release!: (value: unknown) => void;
  jest.spyOn(storage, "get").mockImplementation(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  const hydration = cache.hydrate();
  cache.record(identity, key);
  cache.remove("B");
  release([
    { ...identity, ...key, bech32Address: "wrong" },
    { ...identity, ...key, vaultId: "B" },
  ]);
  await hydration;
  expect(cache.get(identity)?.bech32Address).toBe(key.bech32Address);
  expect(cache.get({ ...identity, vaultId: "B" })).toBeUndefined();
  await cache.flush();
});
test("queued write merges delayed retained-chain hydration before persistence", async () => {
  const { storage, cache } = setup();
  let release!: (value: unknown) => void;
  const get = jest.spyOn(storage, "get").mockImplementation(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  const hydration = cache.hydrate();
  cache.record(identity, key);
  release([
    {
      ...identity,
      ...key,
      vaultId: "retained",
      chainId: "cardano-preprod",
      state: "ready",
    },
  ]);
  await hydration;
  await cache.flush();
  get.mockRestore();
  const data = await storage.get<unknown[]>("public-address-projection:v1");
  expect(data).toHaveLength(2);
  expect(
    cache.get({ ...identity, vaultId: "retained", chainId: "cardano-preprod" })
      ?.state
  ).toBe("stale");
});

test("delayed same-identity hydration fills failed placeholder, persists both hints and preserves failure", async () => {
  const { storage, cache } = setup();
  let release!: (value: unknown) => void;
  const get = jest.spyOn(storage, "get").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const hydration = cache.hydrate();
  cache.fail(identity);
  release([
    {
      ...identity,
      bech32Address: "addr_test_retained",
      ethereumHexAddress: "0xretained",
      state: "ready",
    },
  ]);
  await hydration;
  await cache.flush();
  get.mockRestore();
  const expected = {
    bech32Address: "addr_test_retained",
    ethereumHexAddress: "0xretained",
    state: "stale",
    error: "unavailable",
  };
  expect(cache.get(identity)).toMatchObject(expected);
  expect(await storage.get("public-address-projection:v1")).toEqual([
    expect.objectContaining(expected),
  ]);
});

test.each(["lock", "delete"])(
  "%s during delayed failure hydration cannot resurrect exact identity",
  async (event) => {
    const { storage, cache } = setup();
    let release!: (value: unknown) => void;
    jest.spyOn(storage, "get").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const hydration = cache.hydrate();
    cache.fail(identity);
    if (event === "lock") cache.invalidateSession();
    else cache.remove(identity.vaultId);
    release([{ ...identity, ...key }]);
    await hydration;
    await cache.flush();
    expect(cache.get(identity)).toBeUndefined();
  }
);

test("delayed retained hints never cross full identity or overwrite an unread storage snapshot", async () => {
  const { storage, cache } = setup();
  await storage.set("public-address-projection:v1", [{ ...identity, ...key }]);
  const failRead = jest
    .spyOn(storage, "get")
    .mockRejectedValue(new Error("read unavailable"));
  cache.fail(identity);
  await cache.flush();
  expect(cache.needsRepair).toBe(true);
  failRead.mockRestore();
  expect(await storage.get("public-address-projection:v1")).toEqual([
    { ...identity, ...key },
  ]);
  const fresh = new PublicAddressCache(storage);
  let release!: (value: unknown) => void;
  const delayed = jest.spyOn(storage, "get").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const hydration = fresh.hydrate();
  fresh.fail(identity);
  release([
    { ...identity, ...key, account: identity.account + 1 },
    { ...identity, ...key, chainId: "cardano-preprod" },
    { ...identity, ...key, derivationVersion: 2 },
    { ...identity, ...key, capability: "unknown" },
  ]);
  await hydration;
  await fresh.flush();
  delayed.mockRestore();
  expect(fresh.get(identity)).toMatchObject({
    bech32Address: "",
    ethereumHexAddress: "",
    state: "stale",
    error: "unavailable",
  });
});
