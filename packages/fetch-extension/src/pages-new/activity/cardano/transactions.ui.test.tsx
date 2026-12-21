import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { CardanoHistoryStore } from "@keplr-wallet/stores";
import type { CardanoTxHistoryResponse } from "@keplr-wallet/background";
jest.mock("../../../stores", () => ({ useStore: () => ({}) }));
jest.mock(
  "@layouts-v2/header-layout",
  () => ({ HeaderLayout: ({ children }: any) => children }),
  { virtual: true }
);
import { CardanoTransactionsView } from "./transactions";
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const context = {
  vaultId: "A",
  chainId: "cardano-preview",
  accountIndex: 0,
  address: "addr_test",
  revision: "1",
};
const dto: CardanoTxHistoryResponse = {
  owner: {
    bootId: "boot",
    vaultId: "A",
    fullChainId: "cardano-preview",
    accountIndex: 0,
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    runtimeGeneration: 1,
    configGeneration: 1,
  },
  items: [],
  state: "empty_valid",
  isSettled: true,
  mightHaveMore: false,
  hasDegradedItems: false,
};
async function renderResponse(response: CardanoTxHistoryResponse) {
  const read = jest.fn(async () => response);
  const store = new CardanoHistoryStore(read);
  store.setContext(context);
  await act(async () => {
    root.render(
      <CardanoTransactionsView store={store} onOpen={() => undefined} />
    );
  });
  return { store, read };
}
test("quota failure displays its error without false syncing or empty history", async () => {
  await renderResponse({
    ...dto,
    state: "blockfrost_rate_limited",
    isSettled: false,
    error: "Daily quota exceeded",
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Blockfrost API key usage limit has been reached"
  );
  expect(host.textContent).not.toContain("Wallet is syncing");
  expect(host.textContent).not.toContain("No transactions yet");
});
test("syncing state keeps explicit syncing label", async () => {
  await renderResponse({ ...dto, state: "syncing", isSettled: false });
  expect(host.textContent).toContain("Wallet is syncing. Please wait...");
  expect(host.textContent).not.toContain("No transactions yet");
});
test("connected history context arriving after mount triggers read; pagination and captured row open work", async () => {
  const item = {
    id: "ab".repeat(32),
    status: "confirmed" as const,
    direction: "received" as const,
    amount: "9007199254740993",
  };
  const read = jest.fn(async () => ({
    ...dto,
    state: "ready_with_data" as const,
    items: [item],
    mightHaveMore: true,
  }));
  const store = new CardanoHistoryStore(read),
    open = jest.fn();
  await act(async () => {
    root.render(<CardanoTransactionsView store={store} onOpen={open} />);
  });
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    store.setContext(context);
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("9007199254.740993 ADA");
  const buttons = Array.from(host.querySelectorAll("button"));
  act(() => buttons[0].click());
  expect(open).toHaveBeenCalledWith(item);
  await act(async () => {
    buttons.find((b) => b.textContent === "Load more transactions")!.click();
  });
  expect(read).toHaveBeenLastCalledWith("cardano-preview", true, true);
  act(() => store.setContext(undefined));
  expect(host.textContent).not.toContain("9007199254.740993");
});

test("C2 deadline clears loading and enables actual retry; C4 store retains hidden loadMore argument", async () => {
  jest.useFakeTimers();
  try {
    const { CardanoHistoryController } = await import(
      "../../../../../background/src/cardano/history-controller"
    );
    let stall = true;
    const controller = new CardanoHistoryController(
      {
        owner: () => dto.owner,
        receipts: async () => [],
        open: async () => ({
          read: async () =>
            stall
              ? new Promise(() => undefined)
              : { items: [], mightHaveMore: false },
        }),
        limited: () => false,
      },
      undefined,
      100
    );
    const read = jest.fn((chain: string, more: boolean, visible: boolean) =>
      controller.read(chain, more, visible)
    );
    const store = new CardanoHistoryStore(read);
    store.setContext(context);
    await act(async () => {
      root.render(
        <CardanoTransactionsView store={store} onOpen={() => undefined} />
      );
    });
    expect(store.loading).toBe(true);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(store.loading).toBe(false);
    expect(host.textContent).toContain("Transaction history timed out");
    const retry = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Retry history"
    );
    expect(retry?.disabled).toBe(false);
    stall = false;
    await act(async () => {
      retry?.click();
    });
    expect(host.textContent).toContain("No transactions yet");
    await act(async () => {
      await store.refresh(true, false);
    });
    expect(read).toHaveBeenLastCalledWith("cardano-preview", true, false);
    controller.invalidate();
  } finally {
    jest.useRealTimers();
  }
});

test("actual row shows exact native name/scaled quantity and unknown-decimal raw fallback", async () => {
  await renderResponse({
    ...dto,
    state: "ready_with_data",
    items: [
      {
        id: "ab".repeat(32),
        status: "pending",
        direction: "sent",
        amount: "1124910",
        assets: [
          {
            assetId: "ff",
            amount: "9007199254740993",
            direction: "sent",
            displayName: "Known Native",
            decimals: 6,
          },
          { assetId: "aa", amount: "9007199254740993", direction: "sent" },
        ],
      },
    ],
  });
  expect(host.textContent).toContain("1.12491 ADA");
  expect(host.textContent).toContain("Known Native 9007199254.740993");
  expect(host.textContent).toContain("aa 9007199254740993 raw units");
});
