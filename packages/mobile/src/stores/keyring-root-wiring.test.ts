/**
 * Mobile RootStore keyring wiring against the shared APIs.
 *
 * The mobile `RootStore` composes the `KeyRingStore`
 * (`@keplr-wallet/stores-core`) with the `(eventDispatcher, requester)`
 * constructor and hands the same instance to `KeychainStore`. Constructing the
 * whole `RootStore` under jest would drag the native RN app graph, so this
 * suite proves the wiring in two layers:
 *  1. the store is exercised exactly the way the mobile root composes it
 *     (fake MessageRequester + event dispatcher, real background message classes,
 *     real `RegisterConfig` from `@keplr-wallet/hooks` and the real
 *     mobile import-from-extension util), and
 *  2. the composition bytes of `src/stores/root.tsx` / `src/stores/keychain/index.ts`
 *     are asserted (production import + constructor arity) together with a
 *     removed-API absence scan over every mobile keyring consumer file.
 *
 * The caller-owned raw private-key buffer guarantee is exercised here for the
 * private-key / private-data flows used by the mobile import
 * (utils/import-from-extension) and export (view-private-data) consumers.
 */
import * as fs from "fs";
import * as path from "path";

import {
  ChangeKeyRingNameMsg,
  ChangeUserPasswordMsg,
  CheckPasswordMsg,
  DeleteKeyRingMsg,
  KEYRING_COMMITTED_ERROR_MODULE,
  KeyInfo,
  PlainObject,
  KeyRingStatus,
  NewMnemonicKeyMsg,
  NewPrivateKeyKeyMsg,
  SelectKeyRingMsg,
  ShowSensitiveKeyRingDataMsg,
} from "@keplr-wallet/background";
import { RNG } from "@keplr-wallet/crypto";
import {
  AddressBookConfigMap,
  AddressBookData,
  RegisterConfig,
} from "@keplr-wallet/hooks";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainStore, CosmosQueries, QueriesStore } from "@keplr-wallet/stores";
import { IBCCurrencyRegistrarInner } from "@keplr-wallet/stores-ibc";
import {
  BACKGROUND_PORT,
  Message,
  MessageRequester,
} from "@keplr-wallet/router";

import {
  importFromExtension,
  parseQRCodeDataForImportFromExtension,
  registerExportedKeyRingDatas,
  registerExportedAddressBooks,
} from "../utils/import-from-extension";
import AES, { Counter } from "aes-js";

// Harness necessity, not a behavior statement. The mobile jest harness
// (packages/mobile/jest.config.js) uses the
// react-native preset without the transformIgnorePatterns that the
// extension/stores-core harnesses use, so jest 29 cannot parse the ESM-only
// copies behind `@keplr-wallet/background`'s root barrel (Cardano SDK,
// @cosmjs/encoding -> @scure/base). Only that unrelated root barrel is
// re-pointed at the keyring modules that the composition under test
// actually consumes (the real message classes + keyring types, loaded from the
// in-repo build); everything else — KeyRingStore, RegisterConfig, the
// mobile import util — is loaded for real. jest hoists these calls up.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../background/build/keyring/messages.js"),
  ...jest.requireActual("../../../background/build/keyring/types.js"),
}));
// The Cardano SDK packages are re-exported by the `@keplr-wallet/cardano`
// build (pulled by `@keplr-wallet/stores` via the hooks barrel). They are
// ESM-only for this jest harness and no Cardano code path is exercised here, so
// the three statically imported ones are stubbed.
jest.mock("@cardano-sdk/web-extension", () => ({
  createPersistentCacheStorage: jest.fn(),
}));
jest.mock("@cardano-sdk/tx-construction", () => ({
  CIP20: {},
  minAdaRequired: jest.fn(),
}));
jest.mock("@cardano-sdk/key-management", () => ({
  AddressType: {},
  KeyRole: {},
}));
// Two copies of @cosmjs/encoding exist in this workspace (the hoisted root copy
// required by the `@keplr-wallet/stores` build, and the stale copy under
// packages/mobile/node_modules that jest resolves `@cosmjs/encoding` to from the
// test file). Both are stubbed with the same Buffer-level semantics because the
// hoisted root copy pulls an ESM-only `@scure/base` copy that the mobile jest
// harness cannot parse. No @cosmjs code path is exercised by these tests.
jest.mock("../../../../node_modules/@cosmjs/encoding", () => ({
  fromHex: (hex: string) => Buffer.from(hex, "hex"),
  toHex: (data: Uint8Array) => Buffer.from(data).toString("hex"),
  fromBase64: (base64: string) => Buffer.from(base64, "base64"),
  toBase64: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  fromUtf8: (utf8: string) => Buffer.from(utf8, "utf8"),
  toUtf8: (data: Uint8Array) => Buffer.from(data).toString("utf8"),
  toAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  fromAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  toBech32: (prefix: string, _data: Uint8Array) => `${prefix}1stub`,
  fromBech32: (address: string) => ({
    prefix: address.split("1")[0],
    data: new Uint8Array(),
  }),
  Bech32: {
    encode: () => "stub",
    decode: () => ({ prefix: "", data: new Uint8Array() }),
  },
  JsonSerialized: {},
}));

const PASSWORD = "test-password";

type FakeKeyInfo = KeyInfo & { id: string };

type BackgroundState = {
  status: KeyRingStatus;
  keyInfos: FakeKeyInfo[];
};

class FakeRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  readonly ports: string[] = [];

  constructor(readonly state: BackgroundState) {}

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    this.ports.push(port);
    this.messages.push(msg);

    return Promise.resolve(this.handle(msg) as never);
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }

  types(): string[] {
    return this.messages.map((msg) => msg.type());
  }

  resetMessages(): void {
    this.messages.length = 0;
    this.ports.length = 0;
  }

  private handle(msg: Message<unknown>): unknown {
    const state = this.state;
    const payload = msg as unknown as Record<string, unknown>;

    switch (msg.type()) {
      case "get-keyring-status":
        return {
          status: state.status,
          keyInfos: state.keyInfos,
          needMigration: false,
          isMigrating: false,
        };
      case "get-keyring-status-only":
        return { status: state.status };
      case "select-keyring": {
        state.keyInfos = state.keyInfos.map((keyInfo) => ({
          ...keyInfo,
          isSelected: keyInfo.id === payload["vaultId"],
        }));
        return { status: state.status, keyInfos: state.keyInfos };
      }
      case "change-keyring-name": {
        state.keyInfos = state.keyInfos.map((keyInfo) =>
          keyInfo.id === payload["vaultId"]
            ? {
                ...keyInfo,
                name: payload["name"] as string,
                insensitive: {
                  ...keyInfo.insensitive,
                  keyRingName: payload["name"] as string,
                  keyRingMeta: {
                    ...(keyInfo.insensitive["keyRingMeta"] as object),
                    ...(payload["nameByChain"] === undefined
                      ? {}
                      : { nameByChain: payload["nameByChain"] as string }),
                  },
                },
              }
            : keyInfo
        );
        return { status: state.status, keyInfos: state.keyInfos };
      }
      case "v2/delete-keyring": {
        const target = state.keyInfos.find(
          (keyInfo) => keyInfo.id === payload["vaultId"]
        );
        if (!target) {
          throw new Error("vault not found");
        }
        state.keyInfos = state.keyInfos.filter(
          (keyInfo) => keyInfo.id !== payload["vaultId"]
        );
        return {
          wasSelected: target.isSelected,
          status: state.status,
          keyInfos: state.keyInfos,
        };
      }
      case "unlock-keyring":
        if (payload["password"] !== PASSWORD) {
          throw new Error("wrong password");
        }
        state.status = "unlocked";
        return { status: state.status, keyInfos: state.keyInfos };
      case "lock-keyring":
        state.status = "locked";
        return { status: state.status };
      case "check-keyring-password":
        return payload["password"] === PASSWORD;
      case "ChangeUserPasswordMsg":
        if (
          payload["prevUserPassword"] !== PASSWORD ||
          !payload["newUserPassword"]
        ) {
          throw new Error("wrong password");
        }
        return undefined;
      case "new-private-key-key":
      case "new-mnemonic-key": {
        const id = `vault-${state.keyInfos.length + 1}`;
        const name = payload["name"] as string;
        state.keyInfos = [
          ...state.keyInfos,
          {
            id,
            name,
            type:
              msg.type() === "new-private-key-key" ? "privateKey" : "mnemonic",
            isSelected: true,
            insensitive: {
              keyRingName: name,
              keyRingType:
                msg.type() === "new-private-key-key"
                  ? "privateKey"
                  : "mnemonic",
              keyRingMeta: payload["meta"] as PlainObject,
            },
          },
        ];
        state.status = "unlocked";
        return {
          vaultId: id,
          status: state.status,
          keyInfos: state.keyInfos,
        };
      }
      case "show-sensitive-keyring-data":
        if (payload["password"] !== PASSWORD) {
          throw new Error("wrong password");
        }
        return JSON.stringify({
          mnemonic: "abandon abandon abandon abandon abandon abandon",
        });
      default:
        throw new Error(`unexpected message type: ${msg.type()}`);
    }
  }
}

function makeKeyInfo(
  id: string,
  name: string,
  type: string,
  isSelected: boolean,
  keyRingMeta: PlainObject = {}
): FakeKeyInfo {
  return {
    id,
    name,
    type,
    isSelected,
    insensitive: { keyRingName: name, keyRingType: type, keyRingMeta },
  };
}

function makeStore(
  keyInfos: FakeKeyInfo[] = [],
  status: KeyRingStatus = "locked"
) {
  const events: string[] = [];
  const state: BackgroundState = { status, keyInfos };
  const requester = new FakeRequester(state);
  const eventDispatcher = {
    dispatchEvent: (type: string) => {
      events.push(type);
    },
  };

  // Exactly how the mobile RootStore composes it (see src/stores/root.tsx).
  const store = new KeyRingStore(eventDispatcher, requester);

  return { store, requester, events, state };
}

/**
 * Walks a value graph looking for an alias of `target`, skipping the injected
 * collaborators (`excluded`) so the assertion is about store-owned state and not
 * about the transient message handed to the transport.
 */
function containsAlias(
  root: unknown,
  target: Uint8Array,
  excluded: unknown[],
  maxDepth = 12
): boolean {
  const seen = new WeakSet<object>();

  const walk = (value: unknown, depth: number): boolean => {
    if (depth > maxDepth) {
      return false;
    }
    if (value === target) {
      return true;
    }
    if (value === null || typeof value !== "object") {
      return false;
    }
    if (excluded.some((candidate) => candidate === value)) {
      return false;
    }
    if (seen.has(value as object)) {
      return false;
    }
    seen.add(value as object);

    if (Array.isArray(value)) {
      return value.some((item) => walk(item, depth + 1));
    }

    return Object.values(value).some((item) => walk(item, depth + 1));
  };

  return walk(root, 0);
}

function storeOwnedState(store: KeyRingStore, excluded: unknown[]): unknown[] {
  const mobxAdmin = (store as unknown as { $mobx?: unknown }).$mobx;

  return [
    ...Object.values(store).filter(
      (value) => !excluded.some((candidate) => candidate === value)
    ),
    ...(mobxAdmin ? [mobxAdmin] : []),
  ];
}

describe("mobile RootStore keyring wiring (shared KeyRingStore)", () => {
  it("uses the (eventDispatcher, requester) composition and publishes the status/keyInfos projection", async () => {
    const { store, requester, events } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );

    expect(store.status).toBe("not-loaded");
    await store.waitUntilInitialized();

    expect(requester.ports.every((port) => port === BACKGROUND_PORT)).toBe(
      true
    );
    expect(requester.types()[0]).toBe("get-keyring-status");
    expect(store.status).toBe("unlocked");
    expect(store.isEmpty).toBe(false);
    expect(store.keyInfos.map((keyInfo) => keyInfo.id)).toEqual(["vault-1"]);
    expect(store.selectedKeyInfo?.id).toBe("vault-1");
    expect(events).toEqual([]);
  });

  it("reports the empty status through the same projection", async () => {
    const { store } = makeStore([], "empty");
    await store.waitUntilInitialized();

    expect(store.isEmpty).toBe(true);
    expect(store.selectedKeyInfo).toBeUndefined();
    expect(store.status).toBe("empty");
  });

  it("switching dispatches select-keyring with the vaultId (no numeric index) and republishes keyInfos", async () => {
    const { store, requester, events } = makeStore(
      [
        makeKeyInfo("vault-1", "account-1", "mnemonic", true),
        makeKeyInfo("vault-2", "account-2", "privateKey", false),
      ],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    await store.selectKeyRing("vault-2");

    const select = requester.typed("select-keyring");
    expect(select.length).toBe(1);
    expect(select[0]["vaultId"]).toBe("vault-2");
    expect(store.selectedKeyInfo?.id).toBe("vault-2");
    expect(events).toContain("keplr_keystorechange");
  });

  it("rename dispatches change-keyring-name with vaultId, name and JSON nameByChain", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    await store.changeKeyRingName("vault-1", "renamed", {
      "fetchhub-4": "renamed on fetchhub",
    });

    const rename = requester.typed("change-keyring-name");
    expect(rename.length).toBe(1);
    expect(rename[0]["vaultId"]).toBe("vault-1");
    expect(rename[0]["name"]).toBe("renamed");
    expect(JSON.parse(rename[0]["nameByChain"] as string)).toEqual({
      "fetchhub-4": "renamed on fetchhub",
    });
    expect(store.keyInfos[0].name).toBe("renamed");
  });

  it("delete dispatches v2/delete-keyring with vaultId + password and shrinks the projection", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    await store.deleteKeyRing("vault-1", PASSWORD);

    const deleted = requester.typed("v2/delete-keyring");
    expect(deleted.length).toBe(1);
    expect(deleted[0]["vaultId"]).toBe("vault-1");
    expect(deleted[0]["password"]).toBe(PASSWORD);
    expect(store.keyInfos.length).toBe(0);
  });

  it("password change and password check dispatch the ChangeUserPasswordMsg / check-keyring-password", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    await expect(store.checkPassword(PASSWORD)).resolves.toBe(true);
    await expect(store.checkPassword("nope")).resolves.toBe(false);
    await expect(
      store.changeUserPassword(PASSWORD, "brand-new-password")
    ).resolves.toBeUndefined();

    expect(requester.typed("check-keyring-password").length).toBe(2);
    const changed = requester.typed("ChangeUserPasswordMsg");
    expect(changed.length).toBe(1);
    expect(changed[0]["prevUserPassword"]).toBe(PASSWORD);
    expect(changed[0]["newUserPassword"]).toBe("brand-new-password");
  });

  it("lock/unlock dispatch the lock-keyring / unlock-keyring messages", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    await store.lock();
    expect(requester.types()).toContain("lock-keyring");
    expect(store.status).toBe("locked");

    await store.unlock(PASSWORD);
    expect(requester.types()).toContain("unlock-keyring");
    expect(store.status).toBe("unlocked");
  });
});

describe("caller-owned raw private-key buffer guarantee", () => {
  it("keeps the caller buffer byte-identical across keyRingStore.newPrivateKeyKey and retains no live reference", async () => {
    const { store, requester } = makeStore();
    await store.waitUntilInitialized();
    requester.resetMessages();

    const callerBuffer = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const original = new Uint8Array(callerBuffer);

    const vaultId = await store.newPrivateKeyKey(
      callerBuffer,
      { name: "imported" },
      "imported",
      PASSWORD
    );

    expect(vaultId).toBe("vault-1");
    expect(Array.from(callerBuffer)).toEqual(Array.from(original));

    // The store forwards the caller buffer to the transport message...
    const created = requester.typed("new-private-key-key");
    expect(created.length).toBe(1);
    expect(
      Array.from(created[0]["privateKey"] as unknown as Uint8Array)
    ).toEqual(Array.from(original));

    // ...but keeps no alias of it in any store-owned state.
    expect(
      containsAlias(storeOwnedState(store, [requester]), callerBuffer, [
        requester,
      ])
    ).toBe(false);
    expect(containsAlias(store.keyInfos, callerBuffer, [requester])).toBe(
      false
    );
  });

  it("keeps the caller buffer unchanged after keyRingStore.lock()", async () => {
    const { store, requester } = makeStore();
    await store.waitUntilInitialized();
    requester.resetMessages();

    const callerBuffer = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    const original = new Uint8Array(callerBuffer);

    await store.newPrivateKeyKey(callerBuffer, {}, "imported", PASSWORD);
    await store.lock();

    expect(Array.from(callerBuffer)).toEqual(Array.from(original));
    expect(store.status).toBe("locked");
    expect(
      containsAlias(storeOwnedState(store, [requester]), callerBuffer, [
        requester,
      ])
    ).toBe(false);
  });

  it("the mobile import util keeps the caller-owned raw private-key buffer intact and unpersisted in the store", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-0", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    const rng = (() => []) as unknown as RNG;
    const registerConfig = new RegisterConfig(store, [], rng);

    const exportKeyRingDatas = [
      {
        type: "privateKey" as const,
        key: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
        coinTypeForChain: {},
        bip44HDPath: { account: 44, change: 0, addressIndex: 0 },
        meta: { name: "extension-account" },
      },
    ];

    const captured: Uint8Array[] = [];
    const originalNewPrivateKeyKey = store.newPrivateKeyKey;
    (store as unknown as Record<string, unknown>)["newPrivateKeyKey"] =
      function (
        this: KeyRingStore,
        privateKey: Uint8Array,
        meta: PlainObject,
        name: string,
        password: string | undefined
      ) {
        captured.push(privateKey);
        return originalNewPrivateKeyKey.call(
          this,
          privateKey,
          meta,
          name,
          password
        );
      };

    await registerExportedKeyRingDatas(
      store,
      registerConfig,
      [...exportKeyRingDatas, ...exportKeyRingDatas],
      PASSWORD
    );

    expect(captured.length).toBe(1);
    const callerBuffer = captured[0];
    const original = new Uint8Array(callerBuffer);
    expect(Array.from(callerBuffer)).toEqual(
      Array.from(Uint8Array.from(Buffer.from(exportKeyRingDatas[0].key, "hex")))
    );

    // The creation meta reaches the keyRingMeta projection...
    expect(
      (
        store.keyInfos[store.keyInfos.length - 1].insensitive[
          "keyRingMeta"
        ] as Record<string, unknown>
      )["exportKeyRingDataDuplicationCheckKey"]
    ).toEqual(expect.any(String));

    // ...and the caller-owned raw private key stays intact through lock().
    await store.lock();
    expect(Array.from(callerBuffer)).toEqual(Array.from(original));
    expect(
      containsAlias(storeOwnedState(store, [requester]), callerBuffer, [
        requester,
      ])
    ).toBe(false);
  });

  it("decodes extension direct QR frames with its current AES format and excludes hardware wallets", async () => {
    const wallet = {
      type: "privateKey",
      key: "11".repeat(32),
      coinTypeForChain: {},
      bip44HDPath: { account: 0, change: 0, addressIndex: 0 },
      meta: { name: "fixture" },
    };
    const addressBooks = {
      "fetchhub-4": [{ address: "fetch1fixture", name: "Fixture", memo: "" }],
    };
    const key = Buffer.alloc(32, 1);
    const iv = Buffer.alloc(16, 2);
    const counter = new Counter(0);
    counter.setBytes(iv);
    const aes = new AES.ModeOfOperation.ctr(key, counter);
    const payload = Buffer.from(
      JSON.stringify({
        keyRingDatas: [wallet, { type: "ledger" }, { type: "keystone" }],
        addressBooks,
      })
    );
    const ciphertext = Buffer.from(aes.encrypt(payload)).toString("hex");
    const offset = 120;
    const first = parseQRCodeDataForImportFromExtension(
      JSON.stringify({
        type: "fetch-direct-export",
        total: 2,
        index: 0,
        data: ciphertext.slice(0, offset),
        key: key.toString("hex"),
        iv: iv.toString("hex"),
      })
    );
    const second = parseQRCodeDataForImportFromExtension(
      JSON.stringify({
        type: "fetch-direct-export",
        total: 2,
        index: 1,
        data: ciphertext.slice(offset),
      })
    );
    await expect(importFromExtension(first, [])).rejects.toThrow(
      "frames collected"
    );
    await expect(importFromExtension(second, [])).resolves.toEqual({
      KeyRingDatas: [wallet],
      addressBooks,
    });
  });

  it("the migrated keyInfos-based duplication check re-imports nothing the second time", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-0", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    const rng = (() => []) as unknown as RNG;
    const registerConfig = new RegisterConfig(store, [], rng);
    const exportKeyRingDatas = [
      {
        type: "mnemonic" as const,
        key: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
        coinTypeForChain: {},
        bip44HDPath: { account: 44, change: 0, addressIndex: 0 },
        meta: { name: "extension-mnemonic" },
      },
    ];

    await registerExportedKeyRingDatas(
      store,
      registerConfig,
      exportKeyRingDatas,
      PASSWORD
    );
    expect(requester.typed("new-mnemonic-key").length).toBe(1);

    requester.resetMessages();
    await registerExportedKeyRingDatas(
      store,
      registerConfig,
      exportKeyRingDatas,
      PASSWORD
    );
    expect(requester.types()).toEqual([]);
  });

  it("exported private data (showKeyRing) never becomes store state and stays caller-owned", async () => {
    const { store, requester } = makeStore(
      [makeKeyInfo("vault-1", "account-1", "mnemonic", true)],
      "unlocked"
    );
    await store.waitUntilInitialized();
    requester.resetMessages();

    const payload = await store.showKeyRing("vault-1", PASSWORD);
    const callerBuffer = Buffer.from(payload, "utf8");
    const original = new Uint8Array(callerBuffer);

    expect(JSON.parse(payload).mnemonic).toContain("abandon");
    expect(
      storeOwnedState(store, [requester]).some((value) => value === payload)
    ).toBe(false);

    // The store projection carries display data only, never key material.
    expect(JSON.stringify(store.keyInfos).includes("abandon abandon")).toBe(
      false
    );

    await store.lock();
    expect(Array.from(callerBuffer)).toEqual(Array.from(original));
  });

  it("registerExportedAddressBooks stays address-book only (no key material touched)", async () => {
    const calls: string[] = [];
    const alreadyImported = {
      name: "wallet",
      address: "cosmos1addr",
      memo: "",
    };
    const config = {
      addressBookDatas: [alreadyImported],
      waitLoaded: async () => undefined,
      addAddressBook: (data: AddressBookData) => {
        calls.push(data.address);
      },
    };
    const addressBookConfigMap = {
      getAddressBookConfig: () => config,
    };

    await registerExportedAddressBooks(
      addressBookConfigMap as unknown as AddressBookConfigMap,
      {
        "fetchhub-4": [
          alreadyImported,
          { name: "other", address: "cosmos1other", memo: "" },
        ],
      }
    );

    // The already-imported entry is skipped; only the new address is added.
    expect(calls).toEqual(["cosmos1other"]);
  });
});

describe("composition and removed-API absence", () => {
  const srcRoot = path.resolve(__dirname, "..");
  // The keyring message classes + keyring types loaded through the
  // harness re-point of the `@keplr-wallet/background` root barrel.
  const backgroundKeyringBuild = path.resolve(
    __dirname,
    "../../../background/build/keyring"
  );

  const readSrc = (relative: string) =>
    fs.readFileSync(path.join(srcRoot, relative), "utf8");

  const stripComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");

  const consumerFiles = [
    "stores/root.tsx",
    "stores/keychain/index.ts",
    "components/new/wallet-card/change-wallet.tsx",
    "components/page/launch-cover.tsx",
    "navigation/navigation.tsx",
    "navigation/navigation-tab-with-drawer.tsx",
    "screens/delete-account/index.tsx",
    "screens/home/account-section.tsx",
    "screens/register/end.tsx",
    "screens/register/import-from-extension/index.tsx",
    "screens/register/mnemonic/create-account.tsx",
    "screens/rename-account/index.tsx",
    "screens/setting/index.tsx",
    "screens/setting/items/view-private-data.tsx",
    "screens/setting/screens/security-and-privacy/change-password.tsx",
    "screens/setting/screens/security-and-privacy/index.tsx",
    "screens/unlock/index.tsx",
    "utils/format/format.tsx",
    "utils/import-from-extension/index.ts",
  ];

  it("installs a real IBC registrar and resolves the denomination through the chain store", async () => {
    const root = stripComments(readSrc("stores/root.tsx"));
    expect(root).toMatch(/new IBCCurrencyRegistrarInner\(/);
    const coin = {
      coinMinimalDenom: "uatom",
      coinDenom: "ATOM",
      coinDecimals: 6,
    };
    const chain = {
      rpc: "https://rpc.example.test",
      rest: "https://rest.example.test",
      chainId: "cosmoshub-4",
      chainName: "Cosmos Hub",
      stakeCurrency: coin,
      bip44: { coinType: 118 },
      bech32Config: Bech32Address.defaultBech32Config("cosmos"),
      currencies: [coin],
      feeCurrencies: [coin],
    };
    const chainStore = new ChainStore([
      chain,
      { ...chain, chainId: "fetchhub-4", chainName: "Fetch Hub" },
    ]);
    const kvStore = new MemoryKVStore("test-ibc");
    const hash = "A".repeat(64);
    await kvStore.set("cache-ibc-denom-trace-paths-v3", {
      [`fetchhub/${hash}`]: {
        denomTrace: {
          denom: coin.coinMinimalDenom,
          paths: [
            {
              portId: "transfer",
              channelId: "channel-1",
              clientChainId: chain.chainId,
            },
          ],
        },
        originChainId: chain.chainId,
        originChainUnknown: false,
        counterpartyChainId: chain.chainId,
        counterpartyChainUnknown: false,
        timestamp: Date.now(),
      },
    });
    const queries = new QueriesStore<[CosmosQueries]>(
      kvStore,
      chainStore,
      {},
      CosmosQueries.use()
    );
    new IBCCurrencyRegistrarInner(
      kvStore,
      undefined,
      undefined,
      chainStore,
      {
        hasAccount: () => false,
        getAccount: () => ({ bech32Address: "" }),
      },
      queries
    );
    const denom = `ibc/${hash}`;
    await expect(
      chainStore.getChain("fetchhub-4").findCurrencyAsync(denom)
    ).resolves.toMatchObject({
      coinMinimalDenom: denom,
      coinDecimals: 6,
      originChainId: chain.chainId,
    });
  });

  it("RootStore composes the KeyRingStore with exactly two constructor arguments", () => {
    const root = stripComments(readSrc("stores/root.tsx"));

    expect(
      /import\s*\{[^}]*\bKeyRingStore\b[^}]*\}\s*from\s*"@keplr-wallet\/stores"/.test(
        root
      )
    ).toBe(false);
    expect(
      /import\s*\{[^}]*\bKeyRingStore\b[^}]*\}\s*from\s*"@keplr-wallet\/stores-core"/.test(
        root
      )
    ).toBe(true);
    expect(root.includes('"pbkdf2"')).toBe(false);

    const callSite = "new KeyRingStore(";
    const start = root.indexOf(callSite);
    expect(start).toBeGreaterThan(-1);

    const open = start + callSite.length - 1;
    let depth = 0;
    let end = -1;
    const args: string[] = [];
    let current = "";
    for (let i = open; i < root.length; i++) {
      const char = root[i];
      if (char === "(" || char === "{" || char === "[") {
        depth++;
        if (depth === 1) {
          continue;
        }
      }
      if (char === ")" || char === "}" || char === "]") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
      if (depth === 1 && char === ",") {
        args.push(current.trim());
        current = "";
        continue;
      }
      if (depth >= 1) {
        current += char;
      }
    }
    args.push(current.trim());

    expect(end).toBeGreaterThan(open);
    expect(args.length).toBe(2);
    expect(args[0]).toContain("dispatchEvent");
    expect(args[1]).toContain("RNMessageRequesterInternal");
  });

  it("KeychainStore and the import util refer to the stores-core KeyRingStore", () => {
    expect(
      /from "@keplr-wallet\/stores-core"/.test(
        stripComments(readSrc("stores/keychain/index.ts"))
      )
    ).toBe(true);
    expect(
      /from "@keplr-wallet\/stores"/.test(
        stripComments(readSrc("stores/keychain/index.ts"))
      )
    ).toBe(false);
    expect(
      /from "@keplr-wallet\/stores-core"/.test(
        stripComments(readSrc("utils/import-from-extension/index.ts"))
      )
    ).toBe(true);
  });

  it("the background keyring build backs every dispatched message class", () => {
    const acceptedMessages = jest.requireActual(
      path.join(backgroundKeyringBuild, "messages.js")
    ) as Record<string, unknown>;
    const acceptedTypes = jest.requireActual(
      path.join(backgroundKeyringBuild, "types.js")
    ) as Record<string, unknown>;

    expect(SelectKeyRingMsg).toBe(acceptedMessages["SelectKeyRingMsg"]);
    expect(NewPrivateKeyKeyMsg).toBe(acceptedMessages["NewPrivateKeyKeyMsg"]);
    expect(NewMnemonicKeyMsg).toBe(acceptedMessages["NewMnemonicKeyMsg"]);
    expect(ChangeKeyRingNameMsg).toBe(acceptedMessages["ChangeKeyRingNameMsg"]);
    expect(DeleteKeyRingMsg).toBe(acceptedMessages["DeleteKeyRingMsg"]);
    expect(CheckPasswordMsg).toBe(acceptedMessages["CheckPasswordMsg"]);
    expect(ChangeUserPasswordMsg).toBe(
      acceptedMessages["ChangeUserPasswordMsg"]
    );
    expect(ShowSensitiveKeyRingDataMsg).toBe(
      acceptedMessages["ShowSensitiveKeyRingDataMsg"]
    );
    expect(KEYRING_COMMITTED_ERROR_MODULE).toBe(
      acceptedTypes["KEYRING_COMMITTED_ERROR_MODULE"]
    );
  });

  it("the keyring stack resolves to the in-repo builds, not packages/mobile/node_modules stale copies", () => {
    const staleMobileCopy = path.join("packages", "mobile", "node_modules");

    for (const specifier of [
      "@keplr-wallet/stores-core",
      "@keplr-wallet/background",
      "@keplr-wallet/hooks",
      "@keplr-wallet/cosmos",
      "@keplr-wallet/common",
      "@keplr-wallet/router",
      "@keplr-wallet/crypto",
    ]) {
      const resolved = require.resolve(specifier);
      expect(resolved).not.toContain(staleMobileCopy);
      expect(resolved).toContain(
        path.join("packages", specifier.replace("@keplr-wallet/", ""))
      );
    }
  });

  it("no mobile keyring consumer file uses a removed keyring API", () => {
    const removedUsage =
      /keyRingStore\s*\??\.\s*(multiKeyStoreInfo|selectedKeyRing|keyRingType|changeKeyRing|updateNameKeyRing|updatePassword|setKeyStoreCoinType|getMultiKeyStoreInfo|waitingNameData|getKeyRing)\b/g;
    const enumValueUsage = /KeyRingStatus\s*\./g;
    const staleKeyRingStoreImport =
      /import\s*\{[^}]*\bKeyRingStore\b[^}]*\}\s*from\s*"@keplr-wallet\/stores"/g;

    const hits: string[] = [];
    for (const file of consumerFiles) {
      const source = stripComments(readSrc(file));
      for (const pattern of [
        removedUsage,
        enumValueUsage,
        staleKeyRingStoreImport,
      ]) {
        pattern.lastIndex = 0;
        let match = pattern.exec(source);
        while (match) {
          hits.push(`${file}: ${match[0]}`);
          match = pattern.exec(source);
        }
      }
    }

    // Machine count guard: the scan really visited the whole file list.
    expect(consumerFiles.length).toBe(19);
    expect(hits).toEqual([]);
  });
});
