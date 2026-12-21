import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (node: React.ReactElement) => {
  act(() => root.render(node));
};
const screen = {
  getByLabelText: (label: string) => {
    const node = container.querySelector(`[aria-label="${label}"]`);
    if (!node) throw Error("Missing " + label);
    return node;
  },
  queryByLabelText: (label: string) =>
    container.querySelector(`[aria-label="${label}"]`),
  getByText: (text: string) => {
    const node = Array.from(container.querySelectorAll("*")).find(
      (n) => n.textContent === text
    );
    if (!node) throw Error("Missing " + text);
    return node;
  },
  getByRole: (role: string) => {
    const node = container.querySelector(`[role="${role}"]`);
    if (!node) throw Error("Missing " + role);
    return node;
  },
};
const fireEvent = {
  click: (node: Element) =>
    node.dispatchEvent(new MouseEvent("click", { bubbles: true })),
};
import { CardanoQueriesStore } from "@keplr-wallet/stores";
import type { CardanoFinancialSnapshot } from "@keplr-wallet/background";
import { CardanoFinancial, formatCardanoQuantity } from "./cardano-financial";
const dto: CardanoFinancialSnapshot = {
  owner: {
    bootId: "boot",
    vaultId: "A",
    accountIndex: 0,
    fullChainId: "cardano-preview",
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    runtimeGeneration: 1,
    configGeneration: 1,
  },
  address: "addr_test",
  available: "12345678",
  total: "12345678",
  assets: [
    {
      assetId: "ab".repeat(28),
      quantity: "9007199254740993",
      ticker: "TOKEN",
      decimals: 2,
    },
  ],
  metadataState: "available",
};
test("actual Cardano financial child/store renders precise ADA/native assets", async () => {
  const store = new CardanoQueriesStore(async () => dto);
  render(<CardanoFinancial store={store} />);
  await act(async () =>
    store.setContext({
      vaultId: "A",
      chainId: "cardano-preview",
      accountIndex: 0,
      address: "addr_test",
      revision: "1",
    })
  );
  expect(screen.getByLabelText("ADA balance").textContent).toBe(
    "12.345678 ADA"
  );
  expect(screen.getByText("90071992547409.93")).toBeTruthy();
  expect(screen.getByText("TOKEN")).toBeTruthy();
  act(() => store.setContext(undefined));
  expect(screen.queryByLabelText("ADA balance")).toBeNull();
});
test("loading/error/retry stays separate from known zero", async () => {
  let fail = true;
  const store = new CardanoQueriesStore(async () => {
    if (fail) throw new Error("private");
    return { ...dto, available: "0", assets: [] };
  });
  render(<CardanoFinancial store={store} />);
  await act(async () =>
    store.setContext({
      vaultId: "A",
      chainId: "cardano-preview",
      accountIndex: 0,
      address: "addr_test",
      revision: "1",
    })
  );
  expect(screen.getByRole("alert").textContent).toContain("unavailable");
  expect(screen.queryByLabelText("ADA balance")).toBeNull();
  fail = false;
  await act(async () => fireEvent.click(screen.getByText("Refresh balances")));
  expect(screen.getByLabelText("ADA balance").textContent).toBe("0 ADA");
});
test("precision formatter handles fractional/zero/native integer quantities", () => {
  expect(formatCardanoQuantity("1", 6)).toBe("0.000001");
  expect(formatCardanoQuantity("0", 6)).toBe("0");
  expect(formatCardanoQuantity("1000000", 6)).toBe("1");
  expect(formatCardanoQuantity("9007199254740993", 0)).toBe("9007199254740993");
});
