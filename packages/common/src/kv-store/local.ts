import { KVStore } from "./interface";

export class LocalKVStore implements KVStore {
  constructor(private readonly _prefix: string) {}

  get<T = unknown>(key: string): Promise<T | undefined> {
    const k = this.prefix() + "/" + key;

    const data = localStorage.getItem(k);
    if (data === null) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve(JSON.parse(data));
  }

  set<T = unknown>(key: string, data: T | null): Promise<void> {
    const k = this.prefix() + "/" + key;

    if (data === null) {
      return Promise.resolve(localStorage.removeItem(k));
    }

    return Promise.resolve(localStorage.setItem(k, JSON.stringify(data)));
  }

  async remove(key: string): Promise<void> {
    localStorage.removeItem(`${this.prefix()}/${key}`);
  }

  async listKeys(): Promise<string[]> {
    const prefix = `${this.prefix()}/`;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) keys.push(key.slice(prefix.length));
    }
    return keys;
  }

  prefix(): string {
    return this._prefix;
  }
}
