import {
  CardanoOutgoingJournal,
  type OutgoingIntent,
} from "./outgoing-journal";
import { MemoryKVStore, PrefixKVStore } from "@keplr-wallet/common";

export const intent = (): OutgoingIntent => ({
  schema: 1,
  operationId: "01".repeat(16),
  txId: "02".repeat(32),
  owner: {
    vaultId: "public-A",
    accountIndex: 7,
    fullChainId: "cardano-preview",
  },
  summary: {
    to: "addr_public",
    amount: "2000000",
    chainId: "cardano-preview",
    fee: "1",
    total: "2000001",
    minAdaForTokens: "",
    networkId: "cardano-preview",
    selectedAccountAddress: "addr_public_A",
  },
  bodyHash: "02".repeat(32),
  payloadHash: "03".repeat(32),
  summaryHash: "04".repeat(32),
  createdAt: 1,
  phase: "prepared",
});
const fixture = () => {
  const store = new MemoryKVStore("public-journal");
  return { store, journal: new CardanoOutgoingJournal(store) };
};
test("acknowledged intent and FIFO immutable numbered outcomes survive reconstructed journal", async () => {
  const { store, journal } = fixture();
  const source = intent();
  const prepared = journal.prepare(source);
  source.summary.amount = "999";
  const saved = await prepared;
  expect(saved.summary.amount).toBe("2000000");
  await Promise.all([
    journal.outcome(saved, "accepted", 2),
    journal.outcome(saved, "unknown", 3),
  ]);
  const rows = await new CardanoOutgoingJournal(store).scan();
  expect(rows[0].outcomes.map((o) => o.sequence)).toEqual([1, 2]);
  expect(rows[0].intent.owner.accountIndex).toBe(7);
  await expect(journal.prepare(saved)).rejects.toThrow("already exists");
});
test("intent-only restart is pending_unknown and has no replay", async () => {
  const { store, journal } = fixture();
  await journal.prepare(intent());
  expect((await new CardanoOutgoingJournal(store).scan())[0].status).toBe(
    "pending_unknown"
  );
});
test("failed write never acknowledges", async () => {
  const { store, journal } = fixture();
  store.set = async () => {
    throw new Error("write fault");
  };
  await expect(journal.prepare(intent())).rejects.toThrow("write fault");
  expect(await store.listKeys()).toEqual([]);
});
test.each(["missing", "mismatch", "read-error"])(
  "%s acknowledgement leaves durable intent and cannot replay",
  async (mode) => {
    const { store, journal } = fixture();
    const get = store.get.bind(store);
    let writes = 0;
    const set = store.set.bind(store);
    store.set = async (key, data) => {
      writes++;
      await set(key, data);
    };
    store.get = async <T>(key: string): Promise<T | undefined> => {
      if (writes) {
        if (mode === "read-error") throw new Error("read fault");
        return (mode === "missing" ? undefined : { corrupt: true }) as
          | T
          | undefined;
      }
      return get<T>(key);
    };
    await expect(journal.prepare(intent())).rejects.toThrow();
    store.get = get;
    expect((await journal.scan())[0].status).toBe("pending_unknown");
    await expect(journal.prepare(intent())).rejects.toThrow("already exists");
  }
);
test("accepted-before-outcome failure retains durable intent", async () => {
  const { store, journal } = fixture();
  const saved = await journal.prepare(intent());
  store.set = async () => {
    throw new Error("outcome fault");
  };
  await expect(journal.outcome(saved, "accepted")).rejects.toThrow();
  expect((await journal.scan())[0].status).toBe("pending_unknown");
});
test("missing enumeration, corruption, orphan and sequence gaps fail closed", async () => {
  await expect(
    new CardanoOutgoingJournal({
      get: async () => undefined,
      set: async () => undefined,
      prefix: () => "public",
    }).scan()
  ).rejects.toThrow("enumeration");
  const { store, journal } = fixture();
  await store.set("intent/bad", {});
  await expect(journal.scan()).rejects.toThrow("key");
  for (const mode of ["orphan", "gap", "owner", "hash"]) {
    const f = fixture();
    const saved = await f.journal.prepare(intent());
    const outcome = await f.journal.outcome(saved, "unknown");
    const key = `outcome/${saved.operationId}/1`;
    if (mode === "orphan") await f.store.remove(`intent/${saved.operationId}`);
    if (mode === "gap") {
      await f.store.remove(key);
      await f.store.set(`outcome/${saved.operationId}/2`, {
        ...outcome,
        sequence: 2,
      });
    }
    if (mode === "owner")
      await f.store.set(key, {
        ...outcome,
        owner: { ...outcome.owner, vaultId: "B" },
      });
    if (mode === "hash")
      await f.store.set(key, { ...outcome, intentHash: "00".repeat(32) });
    await expect(f.journal.scan()).rejects.toThrow();
  }
});
test("schema rejects secret, grant and signed CBOR fields", () => {
  const { journal } = fixture();
  for (const field of ["password", "mnemonic", "grant", "signedCbor"])
    expect(() =>
      journal.prepare({ ...intent(), [field]: "secret" } as any)
    ).toThrow("schema");
});

test.each(["missing", "throwing"])(
  "prepare refuses delegated %s enumeration before any write",
  async (mode) => {
    const set = jest.fn(async () => undefined);
    const backing = {
      prefix: () => "public",
      get: async () => undefined,
      set,
      ...(mode === "throwing"
        ? {
            listKeys: async (): Promise<string[]> => {
              throw new Error("enumeration read fault");
            },
          }
        : {}),
    };
    const store = new PrefixKVStore(backing, "cardano.outgoing.v1");
    expect(typeof store.listKeys).toBe("function");
    await expect(
      new CardanoOutgoingJournal(store).prepare(intent())
    ).rejects.toThrow(/enumeration/i);
    expect(set).not.toHaveBeenCalled();
  }
);
