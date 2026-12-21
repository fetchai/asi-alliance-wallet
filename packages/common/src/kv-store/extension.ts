import { BaseKVStore } from "./base";
import { KVStoreProvider, MultiGet } from "./interface";

export class ExtensionKVStore extends BaseKVStore implements MultiGet {
  protected static KVStoreProvider:
    | (KVStoreProvider & {
        multiGet: (keys: string[]) => Promise<{ [key: string]: any }>;
      })
    | undefined;

  constructor(prefix: string) {
    if (!ExtensionKVStore.KVStoreProvider) {
      if (typeof browser === "undefined") {
        console.log(
          "You should use ExtensionKVStore on the extension environment."
        );
      } else if (!browser.storage || !browser.storage.local) {
        console.log(
          "The 'browser' exists, but it doesn't seem to be an extension environment. This can happen in Safari browser."
        );
      } else {
        ExtensionKVStore.KVStoreProvider = {
          get: browser.storage.local.get.bind(browser.storage.local),
          set: browser.storage.local.set.bind(browser.storage.local),
          multiGet: browser.storage.local.get.bind(browser.storage.local),
        };
      }
    }

    if (!ExtensionKVStore.KVStoreProvider) {
      throw new Error("Can't initialize kv store for browser extension");
    }

    super(ExtensionKVStore.KVStoreProvider, prefix);
  }

  async remove(key: string): Promise<void> {
    await browser.storage.local.remove(`${this.prefix()}/${key}`);
  }

  async listKeys(): Promise<string[]> {
    const prefix = `${this.prefix()}/`;
    return Object.keys(await browser.storage.local.get())
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  async multiGet(keys: string[]): Promise<{ [key: string]: any }> {
    // Remove duplications
    keys = Array.from(new Set(keys));

    const res =
      (await ExtensionKVStore.KVStoreProvider!.multiGet(
        keys.map((k) => this.prefix() + "/" + k)
      )) ?? {};
    const prefixedKeys = Object.keys(res);
    for (const prefixedKey of prefixedKeys) {
      const key = prefixedKey.slice(this.prefix().length + 1);
      res[key] = res[prefixedKey];

      delete res[prefixedKey];
    }

    return res;
  }
}
