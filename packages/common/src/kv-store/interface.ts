export interface KVStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, data: T | null): Promise<void>;
  prefix(): string;
  /** Optional physical deletion/enumeration capability; set(null) is not equivalent. */
  persistenceCleanupAvailable?(): boolean;
  remove?(key: string): Promise<void>;
  listKeys?(): Promise<string[]>;
}

export interface MultiGet {
  multiGet(keys: string[]): Promise<{ [key: string]: any }>;
}

export interface KVStoreProvider {
  get(key: string): Promise<{ [key: string]: any }>;
  set(items: { [key: string]: any }): Promise<void>;
}
