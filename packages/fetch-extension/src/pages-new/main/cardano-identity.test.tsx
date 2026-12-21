import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, Route, Routes } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { CardanoQueriesStore } from "@keplr-wallet/stores";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  GetCosmosKeysForEachVaultSettledMsg,
  LockKeyRingMsg,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "../../stores/address-cache-sync-manager";
import { MainPage } from "./index";
import { getJWT } from "@utils/auth";
let mockStores: Record<string, unknown>;
jest.mock("../../stores", () => ({ useStore: () => mockStores }));
jest.mock("@utils/auth", () => ({ getJWT: jest.fn(async () => "") }));
jest.mock("@graphQL/config-api", () => ({ getWalletConfig: async () => ({}) }));
jest.mock("@graphQL/messages-api", () => ({
  messageAndGroupListenerUnsubscribe: jest.fn(),
}));
jest.mock("../../languages", () => ({
  useLanguage: () => ({ fiatCurrency: "usd" }),
}));
jest.mock("@components/confirm", () => ({
  useConfirm: () => ({ confirm: async () => true }),
}));
jest.mock("@components/loading-indicator", () => ({
  useLoadingIndicator: () => ({ setIsLoading: jest.fn() }),
}));
jest.mock("@layouts-v2/header-layout", () => ({
  HeaderLayout: ({ children }: React.PropsWithChildren) => (
    <div>{children}</div>
  ),
}));
jest.mock("@components-v2/dropdown", () => ({
  Dropdown: ({
    children,
    isOpen,
  }: React.PropsWithChildren<{ isOpen: boolean }>) =>
    isOpen ? <div>{children}</div> : null,
}));
jest.mock("./use-cardano-blockfrost-limit", () => ({
  useCardanoBlockfrostLimit: () => undefined,
}));
// Unrelated Cosmos read-plane children are observed boundaries. The real
// MainPage hooks, Cardano child, KeyRingStore, manager and shared picker remain.
jest.mock("./wallet-details", () => ({
  WalletDetailsView: () => <div>Cosmos identity child</div>,
}));
jest.mock("./ledger-app-modal", () => ({ LedgerAppModal: () => null }));
jest.mock("../../components-v2/line-graph", () => ({
  LineGraphView: () => null,
}));
const tick = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
const currency = {
  coinDenom: "ADA",
  coinMinimalDenom: "lovelace",
  coinDecimals: 6,
};
const chain = (chainId: string) => ({
  chainId,
  chainName: chainId,
  features: chainId.startsWith("cardano-") ? ["cardano"] : [],
  currencies: [currency],
  stakeCurrency: currency,
  bip44: { coinType: 1815 },
});
/** Financial identity of the selected vault A on cardano-preview. */
const financialContext = {
  vaultId: "A",
  chainId: "cardano-preview",
  accountIndex: 0,
  address: "addr_test_A",
  revision: "1",
};
const financialOwner = (chainId: string) => ({
  bootId: "ui-boot",
  vaultId: "A",
  accountIndex: 0,
  fullChainId: chainId,
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  runtimeGeneration: 1,
  configGeneration: 1,
});
async function fixture(initial: string, fail = false) {
  let unavailable = fail;
  let financialReady = false;
  const sendMessage = jest.fn(async (_port: string, msg: any): Promise<any> => {
    if (msg instanceof GetKeyRingStatusMsg)
      return {
        status: "unlocked",
        keyInfos: ["A", "B"].map((id) => ({
          id,
          name: "Wallet " + id,
          type: "mnemonic",
          isSelected: id === "A",
          insensitive: {
            bip44Path: { account: id === "A" ? 0 : 1 },
            cardano: { version: 1, capability: "supported" },
          },
        })),
        needMigration: false,
        isMigrating: false,
      };
    if (msg instanceof LockKeyRingMsg) return { status: "locked" };
    if (msg instanceof GetCosmosKeysForEachVaultSettledMsg)
      return msg.vaultIds.map((id: string) =>
        unavailable
          ? {
              status: "rejected",
              vaultId: id,
              reason: { name: "Error", message: "temporarily unavailable" },
            }
          : {
              status: "fulfilled",
              vaultId: id,
              value: {
                vaultId: id,
                bech32Address:
                  (msg.chainId.startsWith("cardano-")
                    ? "addr_test_"
                    : "fetch_") + id,
                ethereumHexAddress: "",
              },
            }
      );
    throw Error("Unexpected transport " + msg.type());
  });
  const requester = { sendMessage } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  const chains = observable({
    current: chain(initial),
    acceptedRevision: 1,
    isInitializing: true,
    modularChainInfos: ["fetchhub-4", "cardano-preview", "cardano-mainnet"].map(
      (id) => ({ chainId: id, cosmos: chain(id) })
    ),
  });
  const manager = new AddressCacheSyncManager(
    chains,
    keyring,
    requester,
    100000,
    3
  );
  const account = jest.fn(() => ({ bech32Address: "fetch_A" }));
  const cardanoQueriesStore = new CardanoQueriesStore(
    async (chainId: string) => {
      if (!financialReady || chainId !== financialContext.chainId)
        throw Error("No financial context in the identity fixture");
      return {
        owner: financialOwner(chainId),
        address: financialContext.address,
        available: "2500000",
        total: "2500000",
        assets: [],
        metadataState: "available" as const,
      };
    },
    async (chainId: string) => ({
      owner: financialOwner(chainId),
      items: [
        {
          id: "ab".repeat(32),
          status: "pending" as const,
          direction: "sent" as const,
          amount: "1000000",
          receiptStatus: "pending_unknown" as const,
        },
      ],
      state: "ready_with_data" as const,
      isSettled: true,
      mightHaveMore: false,
      hasDegradedItems: false,
    })
  );
  mockStores = {
    chainStore: chains,
    keyRingStore: keyring,
    addressCacheSyncManager: manager,
    cardanoQueriesStore,
    accountStore: { getAccount: account },
    analyticsStore: { logEvent: jest.fn(), setUserProperties: jest.fn() },
    chatStore: {
      userDetailsStore: {
        accessToken: "",
        setAccessToken: jest.fn(),
        setWalletConfig: jest.fn(),
      },
    },
    priceStore: { supportedVsCurrencies: { usd: { symbol: "$" } } },
  };
  const element = document.createElement("div");
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <IntlProvider locale="en" messages={{}}>
          <Routes>
            <Route path="/" element={<MainPage />} />
            <Route path="/send" element={<p>Send route</p>} />
            <Route path="/activity" element={<p>Activity route</p>} />
          </Routes>
        </IntlProvider>
      </MemoryRouter>
    );
    await tick();
  });
  return {
    chains,
    keyring,
    manager,
    account,
    financial: cardanoQueriesStore,
    element,
    root,
    recover: () => {
      unavailable = false;
    },
    /** Lets the real CardanoQueriesStore read a snapshot for vault A. */
    setFinancialReady: (ready: boolean) => {
      financialReady = ready;
    },
    /** Real store actions: financial snapshot plus a pending first transaction. */
    async loadFinancial(withPendingTx: boolean) {
      cardanoQueriesStore.setContext(financialContext);
      if (withPendingTx) {
        cardanoQueriesStore.history.setContext(financialContext);
        await cardanoQueriesStore.history.refresh();
      }
      await tick();
    },
    async close() {
      await act(async () => root.unmount());
      manager.dispose();
      cardanoQueriesStore.dispose();
      element.remove();
    },
  };
}
test("real MainPage switches Cosmos→Cardano→Cosmos with stable stores and no Cardano Cosmos auth/account calls", async () => {
  const f = await fixture("fetchhub-4");
  try {
    expect(f.element.textContent).toContain("Cosmos identity child");
    const calls = f.account.mock.calls.length;
    const authCalls = jest.mocked(getJWT).mock.calls.length;
    await act(async () => {
      runInAction(() => {
        f.chains.current = chain("cardano-preview");
        f.chains.acceptedRevision++;
      });
      await tick();
    });
    expect(f.element.textContent).toContain("Wallet address");
    expect(f.element.textContent).toContain("addr_test_A");
    expect(f.element.textContent).not.toContain("Cosmos identity child");
    expect(f.account.mock.calls).toHaveLength(calls);
    expect(jest.mocked(getJWT).mock.calls).toHaveLength(authCalls);
    await act(async () => {
      runInAction(() => {
        f.chains.current = chain("fetchhub-4");
        f.chains.acceptedRevision++;
      });
      await tick();
    });
    expect(f.element.textContent).toContain("Cosmos identity child");
    expect(f.account.mock.calls.length).toBeGreaterThan(calls);
    expect(f.keyring.selectedKeyInfo?.id).toBe("A");
  } finally {
    await f.close();
  }
});
test("actual Cardano identity disables failed copy, retries real manager and opens shared picker/contact book", async () => {
  const f = await fixture("cardano-preview", true);
  try {
    expect(f.account).not.toHaveBeenCalled();
    expect(f.element.textContent).toContain("Address unavailable");
    const button = (text: string) => {
      const b = Array.from(f.element.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === text
      );
      if (!b) throw Error("Missing button " + text);
      return b;
    };
    expect(button("Copy address").disabled).toBe(true);
    f.recover();
    await act(async () => {
      button("Retry addresses").click();
      await tick();
    });
    expect(f.element.textContent).toContain("addr_test_A");
    expect(button("Copy address").disabled).toBe(false);
    await act(async () => {
      button("Wallet A").click();
      await tick();
    });
    expect(f.element.textContent).toContain("Wallet B");
    // Close the stubbed surrounding dropdown via its own real child selection is
    // covered by the native suite; both shared consumers use this same manager.
    await act(async () => {
      button("Your wallets").click();
      await tick();
    });
    expect(f.element.textContent).toContain("Wallet B");
    expect(f.manager.rows["B"].state).toBe("ready");
  } finally {
    await f.close();
  }
});
/** Direct Send entry next to Activity on the real mounted Cardano Home. */
const sendButton = (element: HTMLElement) => {
  const b = Array.from(element.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Send"
  );
  if (!b) throw Error("Missing button Send on Cardano Home");
  return b;
};
test("Cardano Home keeps Send unavailable while the unlocked wallet has no Cardano snapshot", async () => {
  const f = await fixture("cardano-preview");
  try {
    expect(f.keyring.status).toBe("unlocked");
    expect(f.financial.snapshot).toBeUndefined();
    expect(f.element.textContent).toContain("Wallet address");
    const send = sendButton(f.element);
    expect(send.disabled).toBe(true);
    await act(async () => {
      send.click();
      await tick();
    });
    expect(f.element.textContent).not.toContain("Send route");
    expect(f.element.textContent).toContain("Wallet address");
    expect(f.element.textContent).toContain("Activity");
  } finally {
    await f.close();
  }
});
test("Cardano Home keeps Send unavailable for a ready snapshot once the wallet is locked", async () => {
  const f = await fixture("cardano-preview");
  try {
    await act(async () => {
      f.setFinancialReady(true);
      await f.loadFinancial(false);
    });
    expect(f.financial.snapshot?.address).toBe("addr_test_A");
    expect(sendButton(f.element).disabled).toBe(false);
    await act(async () => {
      await f.keyring.lock();
      await tick();
    });
    expect(f.keyring.status).toBe("locked");
    expect(f.financial.snapshot?.address).toBe("addr_test_A");
    const send = sendButton(f.element);
    expect(send.disabled).toBe(true);
    await act(async () => {
      send.click();
      await tick();
    });
    expect(f.element.textContent).not.toContain("Send route");
    expect(f.element.textContent).toContain("Wallet address");
  } finally {
    await f.close();
  }
});
test("the same mounted Home enables Send and routes to /send with a snapshot and a pending first transaction", async () => {
  const f = await fixture("cardano-preview");
  try {
    expect(sendButton(f.element).disabled).toBe(true);
    await act(async () => {
      f.setFinancialReady(true);
      await f.loadFinancial(true);
    });
    expect(f.keyring.status).toBe("unlocked");
    expect(f.financial.snapshot?.address).toBe("addr_test_A");
    const pending = f.financial.history.snapshot?.items;
    expect(pending).toHaveLength(1);
    expect(pending?.[0].status).toBe("pending");
    const send = sendButton(f.element);
    expect(send.disabled).toBe(false);
    await act(async () => {
      send.click();
      await tick();
    });
    expect(f.element.textContent).toContain("Send route");
    expect(f.element.textContent).not.toContain("Wallet address");
  } finally {
    await f.close();
  }
});
