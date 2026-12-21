/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node"]}
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { flowResult, observable, runInAction } from "mobx";
import { TextEncoder, TextDecoder } from "util";
Object.assign(globalThis, {
  TextEncoder,
  TextDecoder,
  Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor,
});
import {
  GetKeyRingStatusMsg,
  InitializeEthereumLedgerKeyMsg,
  KEYRING_COMMITTED_ERROR_MODULE,
  KeyInfo,
  KeyRingStatus,
  NetworkAuthoritySnapshot,
} from "@keplr-wallet/background";
import { KeplrError, Message, MessageRequester } from "@keplr-wallet/router";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo } from "@keplr-wallet/types";
import { LedgerAppModal } from "./index";

let mockStores: Record<string, unknown>;
const mockEvent = jest.fn();
const mockPush = jest.fn();
jest.mock("../../../stores", () => ({ useStore: () => mockStores }));
jest.mock("@utils/global-events", () => ({
  dispatchGlobalEventExceptSelf: (...args: unknown[]) => mockEvent(...args),
}));
jest.mock("@components/notification", () => ({
  useNotification: () => ({ push: mockPush }),
}));
jest.mock("reactstrap", () => ({
  Modal: ({ isOpen, children }: React.PropsWithChildren<{ isOpen: boolean }>) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  ModalBody: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
jest.mock("@components-v2/buttons/button", () => ({
  ButtonV2: ({
    text,
    ...props
  }: {
    text: string;
    disabled: boolean;
    onClick: (ev: React.MouseEvent) => void;
  }) => (
    <button disabled={props.disabled} onClick={props.onClick}>
      {text}
    </button>
  ),
}));

const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const chain = (chainId: string, features: string[] = []): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  rpc: "https://rpc.invalid",
  rest: "https://rest.invalid",
});
const cosmos = chain("cosmos-1");
const ethermint = chain("ethermint-1", ["eth-address-gen"]);
const accounts = () => ({
  disconnect: jest.fn(),
  init: jest.fn().mockResolvedValue(undefined),
  rejectionReason: { module: "keyring", code: 901 },
});
const mounted: Array<() => void> = [];
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => {
  mounted.splice(0).forEach((unmount) => unmount());
  mockEvent.mockReset();
  mockPush.mockReset();
});

async function setup(initial = ethermint.chainId) {
  let owner = "A";
  let status: KeyRingStatus = "unlocked";
  let committed = false;
  let done!: () => void;
  let fail!: (reason: Error) => void;
  const pending = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
  });
  const send = jest.fn(async (_port: string, message: Message<unknown>) => {
    if (message instanceof GetKeyRingStatusMsg) {
      return {
        status,
        keyInfos: ["A", "B"].map(
          (id): KeyInfo => ({
            id,
            name: id,
            type: "ledger",
            isSelected: id === owner,
            insensitive:
              id === "A" && committed ? { Ethereum: { pubKey: "public" } } : {},
          })
        ),
        needMigration: false,
        isMigrating: false,
      };
    }
    if (message instanceof InitializeEthereumLedgerKeyMsg) return pending;
    throw new Error("Unexpected message");
  });
  const dispatchKeyRingEvent = jest.fn();
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: dispatchKeyRingEvent },
    { sendMessage: send } as unknown as MessageRequester
  );
  await keyRingStore.waitUntilInitialized();
  const state = observable({
    selection: { chainId: initial, revision: 11 },
  });
  const select = (chainId: string) =>
    runInAction(() => {
      state.selection = { chainId, revision: state.selection.revision + 1 };
    });
  const selectChain = jest.fn(
    async (id: string, ack: NetworkAuthoritySnapshot) => {
      expect(ack).toEqual(state.selection);
      select(id);
    }
  );
  const cosmosAccount = accounts();
  const ethereumAccount = accounts();
  mockStores = {
    keyRingStore,
    chainStore: {
      get selectionSnapshot() {
        return { ...state.selection };
      },
      get current() {
        return state.selection.chainId === cosmos.chainId ? cosmos : ethermint;
      },
      chainInfos: [cosmos, ethermint],
      modularChainInfos: [cosmos, ethermint].map((info) => ({
        chainId: info.chainId,
        chainName: info.chainName,
        cosmos: info,
      })),
      selectChain,
    },
    accountStore: {
      getAccount: (id: string) =>
        id === cosmos.chainId ? cosmosAccount : ethereumAccount,
    },
  };
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(<LedgerAppModal />);
  });
  const unmount = () => {
    act(() => root.unmount());
    element.remove();
  };
  mounted.push(unmount);
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(element.querySelectorAll("button")).find(
        (item) => item.textContent === label
      );
      expect(button).toBeDefined();
      button?.click();
    });
  const publish = async (id: string, nextStatus: KeyRingStatus) =>
    act(async () => {
      owner = id;
      status = nextStatus;
      await flowResult(keyRingStore.refreshKeyRingStatus());
    });
  return {
    element,
    click,
    send,
    select,
    selectChain,
    publish,
    keyRingStore,
    cosmosAccount,
    ethereumAccount,
    dispatchKeyRingEvent,
    finish: async (error?: Error) =>
      act(async () => {
        committed = true;
        if (error) fail(error);
        else done();
      }),
  };
}

test("sends the captured owner and ACK, then reinitializes the captured account after KeyInfo refresh", async () => {
  const f = await setup();
  const oldKeyInfo = f.keyRingStore.selectedKeyInfo;
  await f.click("Connect");
  expect(f.send).toHaveBeenLastCalledWith(
    "background",
    new InitializeEthereumLedgerKeyMsg("A", {
      chainId: ethermint.chainId,
      revision: 11,
    })
  );
  expect(f.ethereumAccount.init).not.toHaveBeenCalled();
  await f.finish();
  expect(f.keyRingStore.selectedKeyInfo).not.toBe(oldKeyInfo);
  expect(
    f.keyRingStore.selectedKeyInfo?.insensitive?.["Ethereum"]
  ).toBeDefined();
  expect(f.ethereumAccount.disconnect).toHaveBeenCalledTimes(1);
  expect(f.ethereumAccount.init).toHaveBeenCalledTimes(1);
  expect(f.cosmosAccount.init).not.toHaveBeenCalled();
  expect(mockEvent).toHaveBeenCalledWith("keplr_ledger_app_connected", "A");
});

test.each(["owner", "status", "chain"] as const)(
  "old completion remains revoked after %s changes away and back",
  async (kind) => {
    const f = await setup();
    await f.click("Connect");
    switch (kind) {
      case "owner":
        await f.publish("B", "unlocked");
        await f.publish("A", "unlocked");
        break;
      case "status":
        await f.publish("A", "locked");
        await f.publish("A", "unlocked");
        break;
      case "chain":
        await act(async () => f.select(cosmos.chainId));
        await act(async () => f.select(ethermint.chainId));
        break;
    }
    await f.finish();
    expect(mockEvent).not.toHaveBeenCalled();
    expect(f.ethereumAccount.init).not.toHaveBeenCalled();
    expect(f.cosmosAccount.init).not.toHaveBeenCalled();
  }
);

test("Cancel uses acknowledged selection and does not send initialization", async () => {
  const f = await setup(cosmos.chainId);
  expect(f.element.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => f.select(ethermint.chainId));
  await f.click("Cancel");
  expect(f.selectChain).toHaveBeenCalledWith(cosmos.chainId, {
    chainId: ethermint.chainId,
    revision: 12,
  });
  expect(
    f.send.mock.calls.some(
      ([, msg]) => msg instanceof InitializeEthereumLedgerKeyMsg
    )
  ).toBe(false);
  expect(f.element.querySelector('[role="dialog"]')).toBeNull();
});

test("durable after-commit outcome refreshes the store through its committed-message path", async () => {
  const f = await setup();
  await f.click("Connect");
  await f.finish(
    new KeplrError(KEYRING_COMMITTED_ERROR_MODULE, 13, "Committed")
  );
  expect(
    f.keyRingStore.selectedKeyInfo?.insensitive?.["Ethereum"]
  ).toBeDefined();
  expect(f.dispatchKeyRingEvent).toHaveBeenCalledWith("keplr_keystorechange");
  expect(mockPush).toHaveBeenCalled();
  expect(mockEvent).not.toHaveBeenCalled();
});
