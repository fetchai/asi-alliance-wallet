/**
 * Mobile KeychainStore wiring against the shared keyring APIs.
 *
 * `KeychainStore` (src/stores/keychain/index.ts) now takes the
 * `KeyRingStore` from `@keplr-wallet/stores-core` and uses its
 * `unlock` / `checkPassword` methods; the stale react-native-keychain v10
 * `Keychain.Options` annotation is replaced by `SetOptions`.
 * The native keychain module is mocked, the KV store is the
 * `MemoryKVStore`, and the keyring collaborator is the REAL
 * `KeyRingStore` driven by a fake background MessageRequester.
 */
import { MemoryKVStore } from "@keplr-wallet/common";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  BACKGROUND_PORT,
  Message,
  MessageRequester,
} from "@keplr-wallet/router";

import { KeychainStore } from "./index";

// Harness necessity, same reason as in keyring-root-wiring.test.ts: the
// mobile jest harness (packages/mobile/jest.config.js) has no
// transformIgnorePatterns, so the ESM-only copies behind
// `@keplr-wallet/background`'s root barrel cannot be parsed by jest 29. The root
// barrel is re-pointed at the keyring message classes + keyring types
// from the in-repo build; the KeyRingStore and KeychainStore
// under test are loaded for real.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/build/keyring/messages.js"),
  ...jest.requireActual("../../../../background/build/keyring/types.js"),
}));

jest.mock("react-native-keychain", () => ({
  getGenericPassword: jest.fn(),
  setGenericPassword: jest.fn(),
  resetGenericPassword: jest.fn(),
  getSupportedBiometryType: jest.fn(),
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: "BIOMETRY_CURRENT_SET" },
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WhenUnlockedThisDeviceOnly" },
  BIOMETRY_TYPE: { FACE_ID: "FaceID", TOUCH_ID: "TouchID" },
}));

const nativeKeychain = jest.requireMock("react-native-keychain") as {
  getGenericPassword: jest.Mock;
  setGenericPassword: jest.Mock;
  resetGenericPassword: jest.Mock;
  getSupportedBiometryType: jest.Mock;
};

const PASSWORD = "test-password";

class FakeRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  status = "locked";

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    if (port !== BACKGROUND_PORT) {
      throw new Error(`unexpected port ${port}`);
    }
    this.messages.push(msg);

    const payload = msg as unknown as Record<string, unknown>;
    switch (msg.type()) {
      case "get-keyring-status":
        return Promise.resolve({
          status: this.status,
          keyInfos: [],
          needMigration: false,
          isMigrating: false,
        } as never);
      case "unlock-keyring":
        if (payload["password"] !== PASSWORD) {
          throw new Error("wrong password");
        }
        this.status = "unlocked";
        return Promise.resolve({ status: this.status, keyInfos: [] } as never);
      case "lock-keyring":
        this.status = "locked";
        return Promise.resolve({ status: this.status } as never);
      case "check-keyring-password":
        return Promise.resolve(payload["password"] === PASSWORD) as never;
      default:
        throw new Error(`unexpected message type: ${msg.type()}`);
    }
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    Promise.resolve().then(() => resolve());
  });
}

async function makeKeychainStore(options?: { biometryOn?: boolean }) {
  const requester = new FakeRequester();
  const keyRingStore = new KeyRingStore(
    {
      dispatchEvent: () => undefined,
    },
    requester
  );
  const kvStore = new MemoryKVStore("keychain-wiring-test");

  if (options?.biometryOn) {
    await kvStore.set("isBiometryOn", true);
  }

  const keychainStore = new KeychainStore(kvStore, keyRingStore);

  await keyRingStore.waitUntilInitialized();
  await flushMicrotasks();
  await flushMicrotasks();

  return { keychainStore, keyRingStore, requester, kvStore };
}

beforeEach(() => {
  nativeKeychain.getSupportedBiometryType.mockReset();
  nativeKeychain.getSupportedBiometryType.mockResolvedValue("FaceID");
  nativeKeychain.getGenericPassword.mockReset();
  nativeKeychain.getGenericPassword.mockResolvedValue(false);
  nativeKeychain.setGenericPassword.mockReset();
  nativeKeychain.setGenericPassword.mockResolvedValue({
    service: "keplr",
    storage: "keychain",
  });
  nativeKeychain.resetGenericPassword.mockReset();
  nativeKeychain.resetGenericPassword.mockResolvedValue(true);
});

describe("KeychainStore wiring on the KeyRingStore", () => {
  it("composes the stores-core KeyRingStore and restores the biometry projection", async () => {
    const { keychainStore } = await makeKeychainStore({ biometryOn: true });

    expect(keychainStore instanceof KeychainStore).toBe(true);
    expect(keychainStore.isBiometrySupported).toBe(true);
    expect(keychainStore.biometryType).toBe("FaceID");
    expect(keychainStore.isBiometryOn).toBe(true);
  });

  it("tryUnlockWithBiometry unlocks through the unlock-keyring message", async () => {
    nativeKeychain.getGenericPassword.mockResolvedValue({
      username: "keplr",
      password: PASSWORD,
      service: "keplr",
      storage: "keychain",
    });

    const { keychainStore, keyRingStore, requester } = await makeKeychainStore({
      biometryOn: true,
    });
    expect(keyRingStore.status).toBe("locked");

    await keychainStore.tryUnlockWithBiometry();

    const unlock = requester.typed("unlock-keyring");
    expect(unlock.length).toBe(1);
    expect(unlock[0]["password"]).toBe(PASSWORD);
    expect(keyRingStore.status).toBe("unlocked");
  });

  it("tryUnlockWithBiometry fails closed when biometry is off or the credential is missing", async () => {
    const { keychainStore, requester } = await makeKeychainStore();

    await expect(keychainStore.tryUnlockWithBiometry()).rejects.toThrow(
      "Biometry is off"
    );
    expect(requester.typed("unlock-keyring").length).toBe(0);

    const enabled = await makeKeychainStore({ biometryOn: true });
    await expect(enabled.keychainStore.tryUnlockWithBiometry()).rejects.toThrow(
      "Failed to get credentials from keychain"
    );
    expect(enabled.requester.typed("unlock-keyring").length).toBe(0);
  });

  it("turnOnBiometry validates the password with the check-keyring-password and writes v10 keychain options", async () => {
    const { keychainStore, requester, kvStore } = await makeKeychainStore();

    await keychainStore.turnOnBiometry(PASSWORD);

    const check = requester.typed("check-keyring-password");
    expect(check.length).toBe(1);
    expect(check[0]["password"]).toBe(PASSWORD);

    const write = nativeKeychain.setGenericPassword.mock.calls[0];
    expect(write[0]).toBe("keplr");
    expect(write[1]).toBe(PASSWORD);
    // react-native-keychain v10 option shape (fresh object per call, no auth
    // prompt on the iOS write path so SecItemAdd does not challenge).
    expect(Object.keys(write[2]).sort()).toEqual([
      "accessControl",
      "accessible",
    ]);

    expect(keychainStore.isBiometryOn).toBe(true);
    await expect(kvStore.get("isBiometryOn")).resolves.toBe(true);
  });

  it("turnOnBiometry rejects a wrong password without writing a credential", async () => {
    const { keychainStore } = await makeKeychainStore();

    await expect(keychainStore.turnOnBiometry("wrong")).rejects.toThrow(
      "Invalid password"
    );
    expect(nativeKeychain.setGenericPassword).not.toHaveBeenCalled();
    expect(keychainStore.isBiometryOn).toBe(false);
  });

  it("turnOffBiometryWithPassword clears the credential only for a valid password", async () => {
    const { keychainStore, kvStore } = await makeKeychainStore({
      biometryOn: true,
    });

    await expect(
      keychainStore.turnOffBiometryWithPassword("wrong")
    ).rejects.toThrow("Invalid password");
    expect(nativeKeychain.resetGenericPassword).not.toHaveBeenCalled();

    await keychainStore.turnOffBiometryWithPassword(PASSWORD);
    expect(nativeKeychain.resetGenericPassword).toHaveBeenCalledTimes(1);
    expect(keychainStore.isBiometryOn).toBe(false);
    await expect(kvStore.get("isBiometryOn")).resolves.toBe(false);
  });

  it("turnOffBiometry verifies the stored credential through the checkPassword before clearing it", async () => {
    nativeKeychain.getGenericPassword.mockResolvedValue({
      username: "keplr",
      password: PASSWORD,
      service: "keplr",
      storage: "keychain",
    });

    const { keychainStore, requester } = await makeKeychainStore({
      biometryOn: true,
    });

    await keychainStore.turnOffBiometry();

    expect(requester.typed("check-keyring-password").length).toBe(1);
    expect(nativeKeychain.resetGenericPassword).toHaveBeenCalledTimes(1);
    expect(keychainStore.isBiometryOn).toBe(false);
  });

  it("reset drops the stored credential when biometry is on", async () => {
    const { keychainStore } = await makeKeychainStore({ biometryOn: true });

    await keychainStore.reset();

    expect(nativeKeychain.resetGenericPassword).toHaveBeenCalledTimes(1);
    expect(keychainStore.isBiometryOn).toBe(false);
  });

  it("toggleAutoLock persists the auto-lock flag used by the navigation lock gate", async () => {
    const { keychainStore, kvStore } = await makeKeychainStore();

    await keychainStore.toggleAutoLock(true);
    expect(keychainStore.isAutoLockOn).toBe(true);
    await expect(kvStore.get("isAutoLockOn")).resolves.toBe(true);

    await keychainStore.toggleAutoLock(false);
    expect(keychainStore.isAutoLockOn).toBe(false);
  });

  it("write options use the react-native-keychain v10 option surface (no legacy Options type)", async () => {
    const writeOptions = (
      KeychainStore as unknown as { writeOptions: Record<string, unknown> }
    ).writeOptions;

    expect(Object.keys(writeOptions).sort()).toEqual([
      "accessControl",
      "accessible",
    ]);
    expect(writeOptions["accessControl"]).toBe("BIOMETRY_CURRENT_SET");
    expect(writeOptions["accessible"]).toBe("WhenUnlockedThisDeviceOnly");
  });
});
