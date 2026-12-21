import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, useLocation } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import {
  AccountSwitchStore,
  AccountSwitchInteraction,
  InteractionStore,
  KeyRingStore,
} from "@keplr-wallet/stores-core";
import { AccountSwitchCompletion, KeyInfo } from "@keplr-wallet/background";
import { MessageRequester, Router } from "@keplr-wallet/router";
import { ApproveSwitchAccountByAddressPage } from "./index";

let mockStores: Record<string, unknown>;
jest.mock("../../stores", () => ({ useStore: () => mockStores }));
jest.mock("@graphQL/messages-api", () => ({
  messageAndGroupListenerUnsubscribe: jest.fn(),
}));
const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const request = (id: string): AccountSwitchInteraction => ({
  id,
  type: "switch-account-msg",
  isInternal: false,
  tabId: 1,
  windowId: 1,
  uri: "/switch-account-by-address",
  data: {
    operationId: "op-" + id,
    address: "cosmos1" + id,
    origin: "https://dapp.invalid",
    chainId: "cosmoshub-4",
    networkRevision: 9,
    targetVaultId: "B",
    targetAccount: 0,
  },
});
const receipt = (r: AccountSwitchInteraction): AccountSwitchCompletion => ({
  operationId: r.data.operationId,
  interactionId: r.id,
  outcome: "committed",
  targetVaultId: "B",
  chainId: r.data.chainId,
  networkRevision: 9,
});
const Location = () => <span data-location>{useLocation().pathname}</span>;
async function fixture() {
  let selected = "A",
    active = true;
  let decide: (id: string) => Promise<AccountSwitchCompletion> = async (id) =>
    receipt(request(id));
  const info = (id: string): KeyInfo => ({
    id,
    name: id,
    type: "mnemonic",
    isSelected: selected === id,
    insensitive: {},
  });
  const sendMessage = jest.fn(async (_port: string, msg: any): Promise<any> => {
    if (msg.type() === "get-keyring-status")
      return {
        status: "unlocked",
        keyInfos: [info("A"), info("B")],
        needMigration: false,
        isMigrating: false,
      };
    if (msg.type() === "GetInteractionWaitingDataArrayMsg") return [];
    if (msg.type() === "get-account-switch-state") return { active };
    if (msg.type() === "decide-account-switch") {
      if (!msg.approve)
        return { ...receipt(request(msg.interactionId)), outcome: "rejected" };
      return decide(msg.interactionId);
    }
    throw new Error("Unexpected message " + msg.type());
  });
  const requester = { sendMessage } as MessageRequester;
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: jest.fn() },
    requester
  );
  await keyRingStore.waitUntilInitialized();
  const interaction = new InteractionStore(
    { registerMessage: jest.fn(), addHandler: jest.fn() } as unknown as Router,
    requester
  );
  await tick();
  runInAction(() => {
    interaction.data = [request("A")];
  });
  const chainStore = observable({
    current: { chainId: "cosmoshub-4" },
    acceptedRevision: 9,
    syncNetworkProjection: async () => "applied" as const,
  });
  const store = new AccountSwitchStore(interaction, requester, {
    refresh: async () => {
      await keyRingStore.refreshKeyRingStatus();
    },
    syncNetwork: () => chainStore.syncNetworkProjection(),
    matches: (ack) =>
      keyRingStore.selectedKeyInfo?.id === ack.targetVaultId &&
      chainStore.acceptedRevision === ack.networkRevision,
  });
  const analytics = jest.fn();
  const reset = jest.fn();
  mockStores = {
    accountSwitchStore: store,
    keyRingStore,
    chainStore,
    analyticsStore: { logEvent: analytics },
    chatStore: {
      userDetailsStore: { resetUser: reset },
      messagesStore: {
        resetChatList: reset,
        setIsChatSubscriptionActive: reset,
      },
    },
    proposalStore: { resetProposals: reset },
  };
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/switch"]}>
        <IntlProvider
          locale="en"
          messages={{
            "account.switch.title": "Switch {address}",
            "account.switch.paragraph": "{host} requests {address}",
            "chain.suggested.button.approve": "Approve",
            "chain.suggested.button.reject": "Reject",
          }}
        >
          <Location />
          <ApproveSwitchAccountByAddressPage />
        </IntlProvider>
      </MemoryRouter>
    );
    await tick();
  });
  return {
    element,
    store,
    interaction,
    sendMessage,
    analytics,
    setSelected: (id: string) => {
      selected = id;
    },
    setActive: (value: boolean) => {
      active = value;
    },
    setDecide: (fn: typeof decide) => {
      decide = fn;
    },
    close: async () => {
      await act(async () => {
        root.unmount();
        await tick();
      });
      element.remove();
    },
  };
}
function button(element: HTMLElement, text: string): HTMLButtonElement {
  const result = Array.from(element.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(text)
  );
  if (!result) throw new Error("Missing button " + text);
  return result;
}

test("actual page/store waits domain completion and wallet refresh before success navigation", async () => {
  const f = await fixture();
  let resolve!: (ack: AccountSwitchCompletion) => void;
  f.setDecide(
    () =>
      new Promise((yes) => {
        resolve = yes;
      })
  );
  await act(async () => {
    button(f.element, "Approve").click();
    await tick();
  });
  expect(f.element.querySelector("[data-location]")?.textContent).toBe(
    "/switch"
  );
  expect(f.analytics).not.toHaveBeenCalled();
  f.setSelected("B");
  await act(async () => {
    resolve(receipt(request("A")));
    await tick();
  });
  expect(f.element.querySelector("[data-location]")?.textContent).toBe("/");
  expect(f.analytics).toHaveBeenCalledTimes(1);
  await f.close();
});

test("failed decision stays visible; newly first request never replaces captured A or receives its cleanup", async () => {
  const f = await fixture();
  f.setDecide(async () => {
    throw new Error("revoked");
  });
  await act(async () => {
    button(f.element, "Approve").click();
    await tick();
  });
  expect(f.element.querySelector("[role=alert]")?.textContent).toContain(
    "failed"
  );
  expect(f.element.querySelector("[data-location]")?.textContent).toBe(
    "/switch"
  );
  expect(f.analytics).not.toHaveBeenCalled();
  await act(async () => {
    runInAction(() => {
      f.interaction.data = [request("NEW")];
    });
    await tick();
  });
  expect(f.element.textContent).toContain("cosmos1A");
  expect(f.element.textContent).not.toContain("cosmos1NEW");
  expect(button(f.element, "Approve").disabled).toBe(true);
  await f.close();
  expect(
    f.sendMessage.mock.calls
      .filter(([, msg]) => msg.type() === "decide-account-switch")
      .every(([, msg]) => msg.interactionId === "A")
  ).toBe(true);
});
