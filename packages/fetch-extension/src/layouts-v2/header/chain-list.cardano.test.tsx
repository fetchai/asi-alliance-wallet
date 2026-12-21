import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  GetCosmosKeysForEachVaultSettledMsg,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "../../stores/address-cache-sync-manager";
import { ChainList } from "./chain-list";
let mockStores: Record<string, unknown>;
const mockSetLoading = jest.fn();
jest.mock("../../stores", () => ({ useStore: () => mockStores }));
jest.mock("@keplr-wallet/background", () => {
  return {
    ...jest.requireActual("../../../../background/src/keyring/messages"),
    ...jest.requireActual("../../../../background/src/keyring-cosmos/messages"),
  };
});
jest.mock("../../config.ui.var", () => ({ AGENT_ADDRESS: {} }));
jest.mock("@keplr-wallet/stores-core", () => {
  const { TextDecoder, TextEncoder } = jest.requireActual("util");
  Object.assign(globalThis, {
    TextDecoder,
    TextEncoder,
    Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor,
  });
  return jest.requireActual("../../../../stores-core/src/core/keyring");
});
jest.mock(
  "@components/confirm",
  () => ({
    useConfirm: () => ({ confirm: async () => true }),
  }),
  { virtual: true }
);
jest.mock(
  "@components/loading-indicator",
  () => ({
    useLoadingIndicator: () => ({ setIsLoading: mockSetLoading }),
  }),
  { virtual: true }
);
jest.mock(
  "@graphQL/messages-api",
  () => ({
    messageAndGroupListenerUnsubscribe: jest.fn(),
  }),
  { virtual: true }
);
jest.mock("@utils/format", () => jest.requireActual("../../utils/format"), {
  virtual: true,
});
jest.mock("@utils/filters", () => jest.requireActual("../../utils/filters"), {
  virtual: true,
});
jest.mock(
  "@utils/wallet-picker-address-sync",
  () => jest.requireActual("../../utils/wallet-picker-address-sync"),
  { virtual: true }
);
jest.mock(
  "@components-v2/buttons/button",
  () => jest.requireActual("../../components-v2/buttons/button"),
  { virtual: true }
);
jest.mock(
  "@components-v2/card",
  () => jest.requireActual("../../components-v2/card"),
  { virtual: true }
);
jest.mock(
  "@components-v2/search-bar",
  () => jest.requireActual("../../components-v2/search-bar"),
  { virtual: true }
);
jest.mock(
  "@components-v2/tabs/tabsPanel-2",
  () => jest.requireActual("../../components-v2/tabs/tabsPanel-2"),
  { virtual: true }
);
jest.mock(
  "@components-v2/notification-option",
  () => jest.requireActual("../../components-v2/notification-option"),
  { virtual: true }
);
jest.mock(
  "@components-v2/no-results",
  () => jest.requireActual("../../components-v2/no-results"),
  { virtual: true }
);
jest.mock("@assets/svg/wireframe/search.svg", () => "search.svg", {
  virtual: true,
});
jest.mock("@assets/svg/wireframe/check.svg", () => "check.svg", {
  virtual: true,
});
jest.mock("@assets/svg/not-found.svg", () => "not-found.svg", {
  virtual: true,
});
jest.mock(
  "@assets/svg/wireframe/closeImage.svg",
  () => "chrome-extension://fixture/closeImage.svg",
  { virtual: true }
);
const tick = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
const makeChain = (chainId: string) => ({
  chainId,
  chainName: chainId,
  features: chainId.startsWith("cardano-") ? ["cardano"] : [],
  embedded: {},
  bip44: { coinType: 1815 },
  beta: false,
  isTestnet: false,
});
async function fixture(cosmosTab = false) {
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: any): Promise<any> => {
      if (msg instanceof GetKeyRingStatusMsg)
        return {
          status: "unlocked",
          keyInfos: [
            {
              id: "A",
              name: "Wallet A",
              type: "mnemonic",
              isSelected: true,
              insensitive: {
                bip44Path: { account: 0 },
                cardano: { version: 1, capability: "supported" },
              },
            },
          ],
          needMigration: false,
          isMigrating: false,
        };
      if (msg instanceof GetCosmosKeysForEachVaultSettledMsg)
        return [
          {
            status: "fulfilled",
            vaultId: "A",
            value: {
              vaultId: "A",
              bech32Address:
                msg.chainId === "cardano-preview"
                  ? "addr_test_preview_A"
                  : "addr_mainnet_A",
              ethereumHexAddress: "",
            },
          },
        ];
      throw Error("Unexpected transport");
    }),
  } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  let release!: () => void, reject!: (error: Error) => void;
  const ack = new Promise<void>((yes, no) => {
    release = yes;
    reject = no;
  });
  const chainInfos = ["fetchhub-4", "cardano-preview", "cardano-mainnet"].map(
    makeChain
  );
  const chains = observable(
    {
      current: chainInfos[1],
      acceptedRevision: 1,
      selectionOverride: undefined as string | undefined,
      get selectedChainId(): string {
        return this.selectionOverride ?? this.current.chainId;
      },
      chainInfos,
      chainInfosInListUI: cosmosTab
        ? [
            { ...makeChain("custom-beta-1"), beta: true },
            { ...makeChain("cardano-preprod"), beta: true },
          ]
        : [],
      removeChainInfo: jest
        .fn()
        .mockRejectedValue(new Error("Network is now selected")),
      showTestnet: true,
      modularChainInfos: chainInfos.map((c) => ({
        chainId: c.chainId,
        cosmos: c,
      })),
      isEnabledChain: () => true,
      toggleShowTestnet: jest.fn(),
      selectChain: jest.fn(async (id: string) => {
        await ack;
        runInAction(() => {
          const c = chainInfos.find((c) => c.chainId === id);
          if (!c) throw Error("Unknown chain");
          chains.current = c;
          chains.acceptedRevision++;
        });
      }),
    },
    { selectChain: false, removeChainInfo: false }
  );
  const manager = new AddressCacheSyncManager(
    chains,
    keyring,
    requester,
    100000,
    3
  );
  const account = jest.fn((id: string) => {
    if (id.startsWith("cardano-"))
      throw Error("Cosmos account called for Cardano");
    return { bech32Address: "fetch_cosmos" };
  });
  const reset = jest.fn(),
    close = jest.fn();
  mockStores = {
    chainStore: chains,
    keyRingStore: keyring,
    addressCacheSyncManager: manager,
    accountStore: { getAccount: account },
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
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <IntlProvider
          locale="en"
          messages={{ "chain.remove.confirm.paragraph": "Remove {chainName}?" }}
        >
          <ChainList showAddress setIsSelectNetOpen={close} />
        </IntlProvider>
      </MemoryRouter>
    );
    await tick();
  });
  await act(async () => {
    const tab = Array.from(element.querySelectorAll("button")).find(
      (button) => button.textContent === (cosmosTab ? "Cosmos" : "Cardano")
    );
    if (!tab) throw Error("Missing Cardano tab");
    tab.click();
    await tick();
  });
  const click = () => {
    const target = Array.from(element.querySelectorAll("div")).find(
      (e) => e.textContent === "cardano-mainnet"
    );
    if (!target) throw Error("Missing nativechooser chain row");
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };
  return {
    chains,
    manager,
    keyring,
    account,
    reset,
    close,
    element,
    click,
    release,
    reject,
    async stop() {
      await act(async () => root.unmount());
      manager.dispose();
      element.remove();
    },
  };
}
test("actual chooser projects only current fullchain address and awaits selection ACK before closing", async () => {
  const f = await fixture();
  try {
    expect(f.account.mock.calls.every(([id]) => id === "fetchhub-4")).toBe(
      true
    );
    expect(f.element.textContent).toContain("addr_te");
    const before = f.element.textContent;
    await act(async () => {
      f.click();
      await tick();
    });
    expect(f.chains.selectChain).toHaveBeenCalledWith("cardano-mainnet");
    expect(f.close).not.toHaveBeenCalled();
    expect(f.reset).not.toHaveBeenCalled();
    expect(f.chains.current.chainId).toBe("cardano-preview");
    expect(f.element.textContent).toBe(before);
    await act(async () => {
      f.release();
      await tick();
    });
    expect(f.close).toHaveBeenCalledWith(false);
    expect(f.chains.current.chainId).toBe("cardano-mainnet");
    expect(f.manager.rows["A"].address).toBe("addr_mainnet_A");
    expect(f.element.textContent).not.toContain("addr_te");
    expect(f.account.mock.calls.every(([id]) => id === "fetchhub-4")).toBe(
      true
    );
  } finally {
    await f.stop();
  }
});
test("rejected actual chooser ACK keeps current fullchain and visible retry error", async () => {
  const f = await fixture();
  try {
    await act(async () => {
      f.click();
      f.reject(new Error("authority unavailable"));
      await tick();
    });
    expect(f.close).not.toHaveBeenCalled();
    expect(f.reset).not.toHaveBeenCalled();
    expect(f.chains.current.chainId).toBe("cardano-preview");
    expect(f.element.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not change network"
    );
  } finally {
    await f.stop();
  }
});

test("an external committed selection moves the picker checkmark while open", async () => {
  const f = await fixture();
  const selectedRow = () =>
    f.element
      .querySelector('img[alt="Selected network"]')
      ?.closest(".cardContainer")?.textContent;
  try {
    expect(selectedRow()).toContain("cardano-preview");
    await act(async () => {
      runInAction(() => {
        f.chains.current = f.chains.chainInfos[2];
        f.chains.acceptedRevision++;
      });
      await tick();
    });
    expect(selectedRow()).toContain("cardano-mainnet");
    expect(f.chains.selectChain).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
  } finally {
    await f.stop();
  }
});

test("rejected beta removal keeps authoritative modular selection and clears loading", async () => {
  const f = await fixture(true);
  mockSetLoading.mockClear();
  try {
    await act(async () => {
      runInAction(() => {
        f.chains.selectionOverride = "bip122:public";
        f.chains.current = f.chains.chainInfos[0];
        f.chains.acceptedRevision++;
      });
      await tick();
    });
    expect(f.element.textContent).not.toContain("cardano-preprod");
    const fallback = [...f.element.querySelectorAll(".heading")].find(
      (row) => row.textContent === "fetchhub-4"
    );
    expect(
      fallback
        ?.closest(".cardContainer")
        ?.querySelector('img[alt="Selected network"]')
    ).toBeNull();
    const remove = f.element.querySelector('img[src$="closeImage.svg"]');
    expect(remove).not.toBeNull();
    await act(async () => {
      remove?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await tick();
    });
    expect(f.chains.removeChainInfo).toHaveBeenCalledWith("custom-beta-1");
    expect(f.chains.selectChain).not.toHaveBeenCalled();
    expect(f.chains.selectedChainId).toBe("bip122:public");
    expect(f.element.querySelector("[role=alert]")?.textContent).toContain(
      "Could not remove the network"
    );
    expect(mockSetLoading.mock.calls).toEqual([
      ["remove-chain", true],
      ["remove-chain", false],
    ]);
  } finally {
    await f.stop();
  }
});
