import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { observable } from "mobx";
import {
  AccountSwitchStore,
  AccountSwitchInteraction,
  InteractionStore,
  KeyRingStore,
} from "@keplr-wallet/stores-core";
import {
  KeyInfo,
  GetKeyRingStatusMsg,
  GetCosmosKeysForEachVaultSettledMsg,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "./address-cache-sync-manager";
import { StoreProvider } from "./index";

// Inject only the surrounding root factory and browser view boundary. Both
// KeyRingStores/managers, the recipient StoreProvider and global-event helpers
// are production implementations; no selection or event dispatcher is replaced.
let mockRecipient: Record<string, unknown>;
jest.mock("./root", () => ({ createRootStore: () => mockRecipient }));
const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const request: AccountSwitchInteraction = {
  id: "I",
  type: "switch-account-msg",
  isInternal: false,
  tabId: 1,
  windowId: 1,
  uri: "/switch-account-by-address",
  data: {
    operationId: "O",
    origin: "https://dapp.invalid",
    address: "addr_B",
    chainId: "cardano-preview",
    networkRevision: 1,
    targetVaultId: "B",
    targetAccount: 0,
  },
};

test.each(["normal", "local-refresh-fails", "late-hint", "rejected"] as const)(
  "%s ACK hints make another mounted Provider pull current authority without loops",
  async (mode) => {
    let selected = "A",
      failLocal = false,
      decisions = 0;
    const infos = (): KeyInfo[] =>
      ["A", "B", "C"].map((id) => ({
        id,
        name: id,
        type: "mnemonic",
        isSelected: id === selected,
        insensitive: {
          keyRingType: "mnemonic",
          bip44Path: { account: 0 },
          cardano: { version: 1, capability: "supported" },
        },
      }));
    const requester = (view: string) =>
      ({
        sendMessage: jest.fn(async (_port: string, msg: any): Promise<any> => {
          if (msg instanceof GetKeyRingStatusMsg) {
            if (view === "local" && failLocal)
              throw new Error("local refresh unavailable");
            return {
              status: "unlocked",
              keyInfos: infos(),
              needMigration: false,
              isMigrating: false,
            };
          }
          if (msg instanceof GetCosmosKeysForEachVaultSettledMsg)
            return msg.vaultIds.map((id) => ({
              status: "fulfilled",
              vaultId: id,
              value: {
                vaultId: id,
                bech32Address: "addr_" + id,
                ethereumHexAddress: "",
              },
            }));
          if (msg.type() === "decide-account-switch") {
            decisions++;
            if (mode !== "rejected") selected = "B";
            if (mode === "local-refresh-fails") failLocal = true;
            return {
              operationId: "O",
              interactionId: "I",
              targetVaultId: "B",
              chainId: "cardano-preview",
              networkRevision: 1,
              outcome: mode === "rejected" ? "rejected" : "committed",
            };
          }
          throw new Error("Unexpected message " + msg.type());
        }),
      } as MessageRequester);
    const localRequester = requester("local"),
      otherRequester = requester("other");
    const local = new KeyRingStore(
      { dispatchEvent: jest.fn() },
      localRequester
    );
    const other = new KeyRingStore(
      { dispatchEvent: jest.fn() },
      otherRequester
    );
    await Promise.all([
      local.waitUntilInitialized(),
      other.waitUntilInitialized(),
    ]);
    const chains = () =>
      observable({
        current: { chainId: "cardano-preview", features: ["cardano"] },
        acceptedRevision: 1,
        modularChainInfos: [],
        updateEnabledChainIdentifiersFromBackground: jest.fn(
          async () => undefined
        ),
      });
    const localChain = chains(),
      otherChain = chains();
    const localManager = new AddressCacheSyncManager(
      localChain,
      local,
      localRequester,
      100000,
      3
    );
    const otherManager = new AddressCacheSyncManager(
      otherChain,
      other,
      otherRequester,
      100000,
      3
    );
    mockRecipient = {
      keyRingStore: other,
      chainStore: otherChain,
      addressCacheSyncManager: otherManager,
      analyticsStore: { setUserId: jest.fn() },
    };
    (window as unknown as { keplr: unknown }).keplr = {};
    const queued: unknown[] = [];
    const browserBefore = (globalThis as any).browser;
    const postMessage = jest.fn((message: unknown) => {
      queued.push(message);
    });
    (globalThis as any).browser = {
      ...browserBefore,
      extension: {
        ...browserBefore?.extension,
        getViews: () => [{ postMessage }],
      },
    };
    let publish!: (name: string) => void;
    // A separate native view has its own module-local self ID. Load only that
    // real global-events module in isolation; React/store singletons stay shared.
    jest.isolateModules(() => {
      publish = jest.requireActual(
        "../utils/global-events"
      ).dispatchGlobalEventExceptSelf;
    });
    const notify = jest.fn(() => {
      window.dispatchEvent(new Event("keplr_keystorechange"));
      publish("keplr_keyring_changed");
    });
    const store = new AccountSwitchStore(
      { onInteractionDataReceived: jest.fn() } as unknown as InteractionStore,
      localRequester,
      {
        notifyCommitted: notify,
        refresh: async () => {
          await local.refreshKeyRingStatus();
        },
        syncNetwork: async () => "applied",
        matches: () => local.selectedKeyInfo?.id === "B",
      }
    );
    const element = document.createElement("div");
    document.body.appendChild(element);
    const root = createRoot(element);
    try {
      await act(async () => {
        root.render(
          React.createElement(
            StoreProvider,
            null,
            React.createElement("div", null, "recipient stays mounted")
          )
        );
        await tick();
      });
      await act(async () => {
        if (mode === "rejected")
          await expect(store.approve(request)).rejects.toThrow("mismatch");
        else {
          const result = await store.approve(request);
          expect(result.projection).toBe(
            mode === "local-refresh-fails" ? "pending" : "applied"
          );
        }
        await tick();
      });
      expect(decisions).toBe(1);
      if (mode === "rejected") {
        expect(notify).not.toHaveBeenCalled();
        expect(queued).toEqual([]);
        expect(other.selectedKeyInfo?.id).toBe("A");
      } else {
        expect(notify).toHaveBeenCalledTimes(1);
        expect(other.selectedKeyInfo?.id).toBe("A");
        if (mode === "late-hint") selected = "C";
        await act(async () => {
          for (const data of queued.splice(0))
            window.dispatchEvent(new window.MessageEvent("message", { data }));
          await tick();
        });
        expect(other.selectedKeyInfo?.id).toBe(
          mode === "late-hint" ? "C" : "B"
        );
        const selectedId = other.selectedKeyInfo?.id;
        if (!selectedId)
          throw new Error("Missing authoritative selected identity");
        expect(otherManager.rows[selectedId].state).toBe("ready");
        failLocal = false;
        await store.reconcile({
          operationId: "O",
          interactionId: "I",
          targetVaultId: "B",
          chainId: "cardano-preview",
          networkRevision: 1,
          outcome: "committed",
        });
        await tick();
        expect(notify).toHaveBeenCalledTimes(1);
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(queued).toEqual([]);
        expect(decisions).toBe(1);
      }
    } finally {
      await act(async () => {
        root.unmount();
        await tick();
      });
      localManager.dispose();
      otherManager.dispose();
      element.remove();
      (globalThis as any).browser = browserBefore;
    }
  }
);
