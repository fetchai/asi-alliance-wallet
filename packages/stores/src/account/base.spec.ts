import { AccountSetBase, WalletStatus } from "./base";
import { ChainStore } from "../chain";
import { AppCurrency, ChainInfo } from "@keplr-wallet/types";
import { KVStore } from "@keplr-wallet/common";
import { AccountSharedContext } from "./context";
import { MockKeplr } from "@keplr-wallet/provider-mock";

class MockKVStore implements KVStore {
  private store: Map<string, any> = new Map();
  private prefixValue: string = "mock-prefix";

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }

  async set<T = unknown>(key: string, data: T | null): Promise<void> {
    if (data === null) {
      this.store.delete(key);
    } else {
      this.store.set(key, data);
    }
  }

  prefix(): string {
    return this.prefixValue;
  }
}

const accountBaseKVStore = new MockKVStore();

describe("Test Account set base", () => {
  test("Account set base should be inited automatically if `autoInit` is true", async () => {
    const chainInfos: {
      readonly chainId: string;
      readonly bech32Config: {
        readonly bech32PrefixAccAddr: string;
      };
      readonly currencies: AppCurrency[];
    }[] = [
      {
        chainId: "test",
        bech32Config: {
          bech32PrefixAccAddr: "cosmos",
        },
        currencies: [],
      },
    ];
    const chainStore = new ChainStore(chainInfos as ChainInfo[]);

    const accountSetBase = new AccountSetBase(
      {
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        addEventListener: () => {},
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        removeEventListener: () => {},
      },
      chainStore,
      "test",
      {
        suggestChain: false,
        autoInit: true,
      },
      new AccountSharedContext(async () => {
        return new MockKeplr(
          async () => {
            return new Uint8Array(0);
          },
          chainInfos,
          "curious kitchen brief change imitate open close knock cause romance trim offer"
        );
      }),
      accountBaseKVStore
    );

    expect(accountSetBase.walletStatus).toBe(WalletStatus.Loading);

    // Need wait some time to get the Keplr.
    await (() => {
      return new Promise<void>((resolve) => {
        setTimeout(resolve, 1000);
      });
    })();

    expect(accountSetBase.walletStatus).toBe(WalletStatus.Loaded);
    expect(accountSetBase.bech32Address).toBe(
      "cosmos1unx0p9jv79xz278xuk7uuuwj2l99k2sp4vm8wp"
    );
    expect(accountSetBase.isReadyToSendTx).toBe(true);
  });

  test("Account set base should not be inited automatically if `autoInit` is false", async () => {
    const chainInfos: {
      readonly chainId: string;
      readonly bech32Config: {
        readonly bech32PrefixAccAddr: string;
      };
      readonly currencies: AppCurrency[];
    }[] = [
      {
        chainId: "test",
        bech32Config: {
          bech32PrefixAccAddr: "cosmos",
        },
        currencies: [],
      },
    ];
    const chainStore = new ChainStore(chainInfos as ChainInfo[]);

    const accountSetBase = new AccountSetBase(
      {
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        addEventListener: () => {},
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        removeEventListener: () => {},
      },
      chainStore,
      "test",
      {
        suggestChain: false,
        autoInit: false,
      },
      new AccountSharedContext(async () => {
        return new MockKeplr(
          async () => {
            return new Uint8Array(0);
          },
          chainInfos,
          "curious kitchen brief change imitate open close knock cause romance trim offer"
        );
      }),
      accountBaseKVStore
    );

    expect(accountSetBase.walletStatus).toBe(WalletStatus.NotInit);

    // Need wait some time to get the Keplr.
    await (() => {
      return new Promise<void>((resolve) => {
        setTimeout(resolve, 1000);
      });
    })();

    expect(accountSetBase.walletStatus).toBe(WalletStatus.NotInit);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function sequenceFixture() {
  const callbacks: ((result: any) => Promise<void>)[] = [];
  const enables: ReturnType<typeof deferred<void>>[] = [];
  const nonces: ReturnType<typeof deferred<number>>[] = [];
  const context = {
    getKeplr: async () => ({ version: "public-test" }),
    enable: () => {
      const pending = deferred<void>();
      enables.push(pending);
      return pending.promise;
    },
    getKeyMixed: async (
      _chain: string,
      _starknet: boolean,
      _bitcoin: boolean,
      callback: (result: any) => Promise<void>
    ) => {
      callbacks.push(callback);
    },
  } as unknown as AccountSharedContext;
  const store = new AccountSetBase(
    { addEventListener() {}, removeEventListener() {} },
    new ChainStore([
      { chainId: "test", features: [], currencies: [] },
    ] as unknown as ChainInfo[]),
    "test",
    { suggestChain: false, autoInit: false },
    context,
    {
      get: async <T>() => {
        const pending = deferred<number>();
        nonces.push(pending);
        return pending.promise as Promise<T>;
      },
      set: async () => {},
      prefix: () => "sequence",
    }
  );
  const key = (address: string) => ({
    status: "fulfilled",
    value: {
      bech32Address: address,
      ethereumHexAddress: "",
      isNanoLedger: false,
      isKeystone: false,
      name: address,
      pubKey: new Uint8Array(),
    },
  });
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { store, callbacks, enables, nonces, key, tick };
}
test("stale enable rejection cannot reject newer init", async () => {
  const f = sequenceFixture();
  const a = f.store.init();
  await f.tick();
  const b = f.store.init();
  await f.tick();
  f.enables[0].reject(new Error("old"));
  f.enables[1].resolve();
  await Promise.all([a, b]);
  expect(f.store.walletStatus).toBe(WalletStatus.Loading);
  expect(f.callbacks).toHaveLength(1);
});
test("delayed saved nonce cannot publish old key after newer key", async () => {
  const f = sequenceFixture();
  const a = f.store.init();
  await f.tick();
  f.enables[0].resolve();
  await a;
  const old = f.callbacks[0](f.key("old"));
  await f.tick();
  const b = f.store.init();
  await f.tick();
  f.enables[1].resolve();
  await b;
  const current = f.callbacks[1](f.key("new"));
  await f.tick();
  f.nonces[1].resolve(8);
  await current;
  f.nonces[0].resolve(99);
  await old;
  expect(f.store.bech32Address).toBe("new");
  expect(f.store.walletStatus).toBe(WalletStatus.Loaded);
});
test("disconnect fences pending key callback", async () => {
  const f = sequenceFixture();
  const init = f.store.init();
  await f.tick();
  f.enables[0].resolve();
  await init;
  f.store.disconnect();
  await f.callbacks[0](f.key("old"));
  expect(f.nonces).toHaveLength(0);
  expect(f.store.bech32Address).toBe("");
  expect(f.store.walletStatus).toBe(WalletStatus.NotInit);
});
