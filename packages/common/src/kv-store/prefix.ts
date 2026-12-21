import { KVStore } from "./interface";

export class PrefixKVStore implements KVStore {
  constructor(
    protected readonly kvStore: KVStore,
    protected readonly _prefix: string
  ) {}

  prefix(): string {
    return this._prefix;
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const k = this.prefix() + "/" + key;

    return await this.kvStore.get(k);
  }

  persistenceCleanupAvailable(): boolean {
    return (
      !!this.kvStore.remove &&
      !!this.kvStore.listKeys &&
      (this.kvStore.persistenceCleanupAvailable?.() ?? true)
    );
  }

  async remove(key: string): Promise<void> {
    if (!this.kvStore.remove) throw new Error("Physical deletion unavailable");
    await this.kvStore.remove(`${this.prefix()}/${key}`);
  }

  async listKeys(): Promise<string[]> {
    if (!this.kvStore.listKeys) throw new Error("Key enumeration unavailable");
    const prefix = `${this.prefix()}/`;
    return (await this.kvStore.listKeys())
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  async set<T = unknown>(key: string, data: T | null): Promise<void> {
    const k = this.prefix() + "/" + key;

    return await this.kvStore.set(k, data);
  }
}
