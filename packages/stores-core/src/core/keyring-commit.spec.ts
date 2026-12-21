import { KeyRingStore, KeyRingCommandAfterCommitError } from "./keyring";
import { flowResult } from "mobx";
import { KeplrError } from "@keplr-wallet/router";
import {
  GetKeyRingStatusMsg,
  SelectKeyRingMsg,
  KEYRING_COMMITTED_ERROR_MODULE,
} from "@keplr-wallet/background";

for (const refreshFails of [false, true])
  it(`committed transport envelope keeps generation and never repeats mutation when refresh fails=${refreshFails}`, async () => {
    let initialized = false;
    const sendMessage = jest
      .fn()
      .mockImplementation(async (_port: string, msg: unknown) => {
        if (msg instanceof SelectKeyRingMsg)
          throw new KeplrError(
            KEYRING_COMMITTED_ERROR_MODULE,
            42,
            "Wallet state committed; refresh before another operation"
          );
        if (msg instanceof GetKeyRingStatusMsg) {
          if (initialized && refreshFails)
            throw new Error("public status transport failure");
          return {
            status: "locked",
            keyInfos: [],
            needMigration: false,
            isMigrating: false,
          };
        }
        throw new Error("unexpected test message");
      });
    const store = new KeyRingStore(
      { dispatchEvent: jest.fn() },
      { sendMessage }
    );
    await store.waitUntilInitialized();
    initialized = true;
    const error = await flowResult(store.selectKeyRing("public-wallet")).then(
      () => null,
      (error) => error
    );
    expect(error).toBeInstanceOf(KeyRingCommandAfterCommitError);
    expect(error.committed).toBe(true);
    expect(error.generation).toBe(42);
    expect(
      sendMessage.mock.calls.filter(
        ([, msg]) => msg instanceof SelectKeyRingMsg
      )
    ).toHaveLength(1);
    expect(
      sendMessage.mock.calls.filter(
        ([, msg]) => msg instanceof GetKeyRingStatusMsg
      )
    ).toHaveLength(2);
  });
