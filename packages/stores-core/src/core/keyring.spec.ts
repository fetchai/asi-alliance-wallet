import { KeyRingStore } from "./keyring";
import {
  GetKeyRingStatusMsg,
  KeyInfo,
  SelectKeyRingMsg,
  DeleteKeyRingMsg,
  LockKeyRingMsg,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
const info = (id: string, selected = false): KeyInfo => ({
  id,
  name: id,
  type: "mnemonic",
  isSelected: selected,
  insensitive: {},
});
test("old status response cannot overwrite a later selection ACK", async () => {
  const initial = {
    status: "unlocked",
    keyInfos: [info("A", true), info("B")],
    needMigration: false,
    isMigrating: false,
  };
  let late!: (value: typeof initial) => void,
    delay = false;
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg) {
        if (delay)
          return new Promise<typeof initial>((r) => {
            late = r;
          });
        return initial;
      }
      if (msg instanceof SelectKeyRingMsg)
        return { ...initial, keyInfos: [info("A"), info("B", true)] };
      throw Error("Unexpected message");
    }),
  } as MessageRequester;
  const events = { dispatchEvent: jest.fn() };
  const store = new KeyRingStore(events, requester);
  await store.waitUntilInitialized();
  delay = true;
  const pending = store.refreshKeyRingStatus();
  await store.selectKeyRing("B");
  late(initial);
  await pending;
  expect(store.selectedKeyInfo?.id).toBe("B");
  expect(events.dispatchEvent).toHaveBeenCalledWith("keplr_keystorechange");
});
test("nonselected deletion and lock publish ACK events after authoritative data", async () => {
  const events = { dispatchEvent: jest.fn() };
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg)
        return { status: "unlocked", keyInfos: [info("A", true), info("B")] };
      if (msg instanceof DeleteKeyRingMsg)
        return {
          status: "unlocked",
          wasSelected: false,
          keyInfos: [info("A", true)],
        };
      if (msg instanceof LockKeyRingMsg) return { status: "locked" };
      throw Error("Unexpected message");
    }),
  } as MessageRequester;
  const store = new KeyRingStore(events, requester);
  await store.waitUntilInitialized();
  await store.deleteKeyRing("B", "public");
  expect(store.keyInfos.map((i) => i.id)).toEqual(["A"]);
  expect(events.dispatchEvent).toHaveBeenCalledTimes(1);
  await store.lock();
  expect(store.status).toBe("locked");
  expect(events.dispatchEvent).toHaveBeenCalledTimes(2);
});
