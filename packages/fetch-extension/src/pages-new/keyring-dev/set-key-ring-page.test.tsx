import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { IntlProvider } from "react-intl";
import { observable } from "mobx";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  GetCosmosKeysForEachVaultSettledMsg,
  SelectKeyRingMsg,
  KeyInfo,
  VaultKeyResponses,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "../../stores/address-cache-sync-manager";
import { SetKeyRingPage } from "./index";
import { YourWallets } from "../contact-book/your-wallets";

// Only inject the surrounding application context. Real store, observer, manager,
// message classes, address hook, picker, contact book, cards and search are used.
let mockStores: Record<string, unknown>;
jest.mock("../../stores", () => ({ useStore: () => mockStores }));
jest.mock("@components/loading-indicator", () => ({
  useLoadingIndicator: () => ({ setIsLoading: jest.fn() }),
}));
jest.mock("@graphQL/messages-api", () => ({
  messageAndGroupListenerUnsubscribe: jest.fn(),
}));
const info = (id: string, selected = false): KeyInfo => ({
  id,
  name: `Wallet ${id}`,
  type: "mnemonic",
  isSelected: selected,
  insensitive: {
    bip44Path: { account: 0 },
    cardano: { capability: "supported" },
  },
});
const flush = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};
test("actual picker/contact book share wallet-bound projection, show settled failure and ACK selection/rename/delete without remount", async () => {
  let infos = [info("A", true), info("B"), info("C")];
  let failures = true;
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg)
        return {
          status: "unlocked",
          keyInfos: infos,
          needMigration: false,
          isMigrating: false,
        };
      if (msg instanceof GetCosmosKeysForEachVaultSettledMsg)
        return infos.map((i) =>
          i.id === "C" && failures
            ? {
                status: "rejected",
                vaultId: i.id,
                reason: { name: "Error", message: "offline" },
              }
            : {
                status: "fulfilled",
                vaultId: i.id,
                value: {
                  vaultId: i.id,
                  bech32Address: `addr_test_${i.id}_public`,
                  ethereumHexAddress: "",
                },
              }
        ) as VaultKeyResponses;
      if (msg instanceof SelectKeyRingMsg) {
        infos = infos.map((i) => ({ ...i, isSelected: i.id === msg.vaultId }));
        return { status: "unlocked", keyInfos: infos };
      }
      throw Error("Unexpected message");
    }),
  } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  const chainStore = observable({
    current: { chainId: "cardano-preview", features: ["cardano"] },
  });
  const manager = new AddressCacheSyncManager(
    chainStore,
    keyring,
    requester,
    100000,
    3
  );
  const reset = jest.fn();
  mockStores = {
    chainStore,
    keyRingStore: keyring,
    addressCacheSyncManager: manager,
    analyticsStore: { logEvent: jest.fn() },
    proposalStore: { resetProposals: reset },
    chatStore: {
      userDetailsStore: { resetUser: reset },
      messagesStore: {
        resetChatList: reset,
        setIsChatSubscriptionActive: reset,
      },
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <IntlProvider locale="en" messages={{}}>
            <SetKeyRingPage navigateTo="/" />
            <YourWallets
              selectWalletFromList={jest.fn()}
              onBackButton={jest.fn()}
            />
          </IntlProvider>
        </MemoryRouter>
      );
      await flush();
    });
    expect(container.textContent).toContain("Wallet A");
    expect(container.textContent).toContain("Wallet B");
    expect(container.textContent).toContain("Address unavailable");
    expect(manager.rows["A"].state).toBe("ready");
    await act(async () => {
      const heading = Array.from(container.querySelectorAll("div")).find(
        (el) => el.textContent === "Wallet B"
      );
      if (!heading) throw Error("Missing Wallet B row");
      heading.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await flush();
    });
    expect(keyring.selectedKeyInfo?.id).toBe("B");
    infos = infos.map((i) => (i.id === "A" ? { ...i, name: "Renamed A" } : i));
    await act(async () => {
      await keyring.refreshKeyRingStatus();
      await flush();
    });
    expect(container.textContent).toContain("Renamed A");
    infos = infos.filter((i) => i.id !== "C");
    failures = false;
    await act(async () => {
      await keyring.refreshKeyRingStatus();
      await flush();
    });
    expect(container.textContent).not.toContain("Wallet C");
    expect(manager.rows["C"]).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    manager.dispose();
    container.remove();
  }
});

// The production Provider owns cross-view event subscriptions. Inject its root
// factory only; the identity store and address observer remain actual objects.
jest.mock("../../stores/root", () => ({ createRootStore: () => mockStores }));
test("actual StoreProvider refreshes cross-view ACK status and disposes pending address observer on unmount", async () => {
  const { StoreProvider } =
    jest.requireActual<typeof import("../../stores")>("../../stores");
  let infos = [info("A", true)],
    status = "unlocked";
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg)
        return {
          status,
          keyInfos: infos,
          needMigration: false,
          isMigrating: false,
        };
      if (msg instanceof GetCosmosKeysForEachVaultSettledMsg)
        return infos.map((i) => ({
          status: "fulfilled",
          vaultId: i.id,
          value: {
            vaultId: i.id,
            bech32Address: `addr_${i.id}`,
            ethereumHexAddress: "",
          },
        })) as VaultKeyResponses;
      throw Error("Unexpected message");
    }),
  } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  const chainStore = observable({
    current: { chainId: "cardano-preview", features: ["cardano"] },
    modularChainInfos: [],
    updateEnabledChainIdentifiersFromBackground: jest.fn(async () => undefined),
  });
  const manager = new AddressCacheSyncManager(
    chainStore,
    keyring,
    requester,
    100000,
    3
  );
  mockStores = {
    keyRingStore: keyring,
    addressCacheSyncManager: manager,
    chainStore,
    analyticsStore: { setUserId: jest.fn() },
  };
  (window as unknown as { keplr: unknown }).keplr = {};
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const event = (name: string) =>
    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: {
          type: "__global_event_except_self",
          eventName: name,
          viewId: "other-surface",
        },
      })
    );
  try {
    await act(async () => {
      root.render(
        <StoreProvider>
          <div>production event owner</div>
        </StoreProvider>
      );
      await flush();
    });
    infos = [{ ...info("A", true), name: "Other surface rename" }];
    await act(async () => {
      event("keplr_keyring_changed");
      await flush();
    });
    expect(keyring.keyInfos[0].name).toBe("Other surface rename");
    expect(manager.rows["A"].state).toBe("ready");
    status = "locked";
    await act(async () => {
      event("keplr_keyring_locked");
      expect(manager.rows).toEqual({});
      await flush();
    });
    expect(keyring.status).toBe("locked");
    expect(manager.rows).toEqual({});
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
  const count = (requester.sendMessage as jest.Mock).mock.calls.length;
  await act(async () => {
    event("keplr_keyring_changed");
    await flush();
  });
  expect((requester.sendMessage as jest.Mock).mock.calls.length).toBe(count);
});
