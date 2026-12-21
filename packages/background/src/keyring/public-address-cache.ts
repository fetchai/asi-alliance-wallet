import { KVStore } from "@keplr-wallet/common";
import { Key } from "@keplr-wallet/types";

export type PublicAddressIdentity = {
  vaultId: string;
  chainId: string;
  account: number;
  derivationVersion: 1;
  keyType: string;
  capability: string;
};
export type PublicAddressEntry = PublicAddressIdentity & {
  bech32Address: string;
  ethereumHexAddress: string;
  state: "ready" | "stale";
  error?: "unavailable";
};
const storageKey = "public-address-projection:v1";
const identityKey = (identity: PublicAddressIdentity) =>
  JSON.stringify([
    identity.vaultId,
    identity.chainId,
    identity.account,
    identity.derivationVersion,
    identity.keyType,
    identity.capability,
  ]);

/** Derivable public projection. Never grants key access or owns SDK derivation. */
export class PublicAddressCache {
  private entries = new Map<string, PublicAddressEntry>();
  private epoch = 0;
  private hydrated = false;
  private hydrateFlight: Promise<void> | undefined;
  private writeTail: Promise<void> = Promise.resolve();
  private removed = new Set<string>();
  private persistenceFailed = false;

  constructor(private readonly storage: KVStore) {}

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    if (this.hydrateFlight) return this.hydrateFlight;
    const epoch = this.epoch;
    const flight = (async () => {
      try {
        const data = await this.storage.get<unknown>(storageKey);
        if (epoch !== this.epoch) return;
        if (Array.isArray(data))
          for (const value of data.slice(0, 2000)) {
            const entry = this.parse(value);
            if (entry && !this.removed.has(entry.vaultId)) {
              const id = identityKey(entry);
              const current = this.entries.get(id);
              if (!current) this.entries.set(id, entry);
              else if (
                current.state === "stale" &&
                current.error === "unavailable"
              ) {
                // A fast failed refresh is not a newer successful derivation.
                // Retain stored hints only for this exact full identity, keeping
                // the failure visible and never replacing newer ready data.
                this.entries.set(id, {
                  ...current,
                  bech32Address: current.bech32Address || entry.bech32Address,
                  ethereumHexAddress:
                    current.ethereumHexAddress || entry.ethereumHexAddress,
                });
              }
            }
          }
        this.hydrated = true;
      } catch {
        // An unavailable read is not evidence of inconsistency or corruption.
        this.persistenceFailed = true;
      }
    })();
    this.hydrateFlight = flight;
    try {
      await flight;
    } finally {
      if (this.hydrateFlight === flight) this.hydrateFlight = undefined;
    }
  }

  private parse(value: unknown): PublicAddressEntry | undefined {
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (
      typeof row["vaultId"] !== "string" ||
      !row["vaultId"] ||
      typeof row["chainId"] !== "string" ||
      !row["chainId"] ||
      typeof row["account"] !== "number" ||
      !Number.isSafeInteger(row["account"]) ||
      row["account"] < 0 ||
      row["derivationVersion"] !== 1 ||
      typeof row["keyType"] !== "string" ||
      typeof row["capability"] !== "string" ||
      typeof row["bech32Address"] !== "string" ||
      typeof row["ethereumHexAddress"] !== "string" ||
      row["bech32Address"].length > 256 ||
      row["ethereumHexAddress"].length > 128
    )
      return;
    // Explicit whitelist: arbitrary stored properties cannot enter responses/writes.
    return {
      vaultId: row["vaultId"],
      chainId: row["chainId"],
      account: row["account"],
      derivationVersion: 1,
      keyType: row["keyType"],
      capability: row["capability"],
      bech32Address: row["bech32Address"],
      ethereumHexAddress: row["ethereumHexAddress"],
      state: "stale",
      ...(row["error"] === "unavailable"
        ? { error: "unavailable" as const }
        : {}),
    };
  }

  get(identity: PublicAddressIdentity): PublicAddressEntry | undefined {
    const entry = this.entries.get(identityKey(identity));
    return entry && !this.removed.has(identity.vaultId)
      ? { ...entry }
      : undefined;
  }

  record(
    identity: PublicAddressIdentity,
    key: Pick<Key, "bech32Address" | "ethereumHexAddress">
  ): void {
    if (this.removed.has(identity.vaultId)) return;
    this.entries.set(identityKey(identity), {
      ...identity,
      bech32Address: key.bech32Address,
      ethereumHexAddress: key.ethereumHexAddress,
      state: "ready",
    });
    this.persist();
  }

  fail(identity: PublicAddressIdentity): void {
    if (this.removed.has(identity.vaultId)) return;
    const previous = this.get(identity);
    this.entries.set(identityKey(identity), {
      ...identity,
      bech32Address: previous?.bech32Address ?? "",
      ethereumHexAddress: previous?.ethereumHexAddress ?? "",
      state: "stale",
      error: "unavailable",
    });
    this.persist();
  }

  remove(vaultId: string): void {
    this.removed.add(vaultId);
    for (const [id, entry] of this.entries)
      if (entry.vaultId === vaultId) this.entries.delete(id);
    this.persist();
  }

  invalidateSession(): void {
    ++this.epoch;
    this.entries.clear();
    this.hydrated = true;
    this.persist();
  }

  private persist(): void {
    // Keep the real storage operation owned until completion; never race a lock timeout.
    this.writeTail = this.writeTail
      .then(async () => {
        // Merge retained persisted identities before a write; never replace an
        // unreadable snapshot with a partial in-memory one after transient I/O.
        await this.hydrate();
        if (!this.hydrated)
          throw new Error("Public cache hydration unavailable");
        const rows = [...this.entries.values()].filter(
          (row) => !this.removed.has(row.vaultId)
        );
        await this.storage.set(storageKey, rows);
        this.persistenceFailed = false;
      })
      .catch(() => {
        this.persistenceFailed = true;
      });
  }

  async flush(): Promise<void> {
    await this.writeTail;
  }
  get needsRepair(): boolean {
    return this.persistenceFailed;
  }
}
