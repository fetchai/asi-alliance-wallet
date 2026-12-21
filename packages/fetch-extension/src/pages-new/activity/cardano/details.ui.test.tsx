import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, Routes, Route } from "react-router";
import { CardanoHistoryStore } from "@keplr-wallet/stores";
let mockHistory: CardanoHistoryStore;
jest.mock("../../../stores", () => ({
  useStore: () => ({ cardanoQueriesStore: { history: mockHistory } }),
}));
jest.mock(
  "@layouts-v2/header-layout",
  () => ({ HeaderLayout: ({ children }: any) => children }),
  { virtual: true }
);
import { CardanoActivityDetails, cardanoExplorerUrl } from "./details";
test("details preserve captured chain and exact amounts then invalidate on owner/config context change", async () => {
  const id = "ab".repeat(32);
  mockHistory = new CardanoHistoryStore(async () => ({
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
    items: [
      {
        id,
        status: "confirmed",
        direction: "unknown",
        isDegraded: true,
        fee: "123",
        assets: [
          {
            assetId: "ff",
            amount: "9007199254740993",
            direction: "received",
            displayName: "Asset",
          },
        ],
      },
    ],
    state: "ready_with_data",
    isSettled: true,
    mightHaveMore: false,
    hasDegradedItems: true,
  }));
  mockHistory.setContext({
    vaultId: "A",
    chainId: "cardano-preview",
    accountIndex: 0,
    address: "addr_test",
    revision: "1",
  });
  await mockHistory.refresh();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/activity/cardano/" + id,
              state: {
                ownerKey: mockHistory.captureKey,
                chainName: "Captured Preview",
                explorerTxUrl: "https://preview.example/tx/{txHash}",
              },
            },
          ]}
        >
          <Routes>
            <Route
              path="/activity/cardano/:txId"
              element={<CardanoActivityDetails />}
            />
          </Routes>
        </MemoryRouter>
      )
    );
    expect(host.textContent).toContain("Captured Preview transaction");
    expect(host.textContent).toContain("Amount unavailable");
    expect(host.textContent).toContain("9007199254740993 raw units");
    expect(host.querySelector("a")?.href).toBe(
      "https://preview.example/tx/" + id
    );
    await act(async () => mockHistory.setContext(undefined));
    expect(host.textContent).toContain("no longer available");
    expect(host.querySelector("a")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
test("explorer accepts only captured HTTPS templates and canonical transaction ids", () => {
  expect(
    cardanoExplorerUrl("javascript:{txHash}", "ab".repeat(32))
  ).toBeUndefined();
  expect(
    cardanoExplorerUrl("https://example/{txHash}", "../other")
  ).toBeUndefined();
});

test("corrected captured topup and separate fee with metadata/raw fallback", async () => {
  const { projectCapturedReceipts } = await import(
    "../../../../../background/src/cardano/cardano-pending-history"
  );
  const id = "cd".repeat(32),
    owner = {
      bootId: "boot",
      vaultId: "A",
      fullChainId: "cardano-preview",
      accountIndex: 0,
      authorityRevision: 1,
      vaultSessionEpoch: 1,
      selectionEpoch: 1,
      runtimeGeneration: 1,
      configGeneration: 1,
    };
  const item = projectCapturedReceipts(
    [
      {
        intent: {
          owner,
          txId: id,
          createdAt: 1,
          summary: {
            amount: "0",
            minAdaForTokens: "1124910",
            fee: "174301",
            to: "to",
            selectedAccountAddress: "from",
            assets: [
              { assetId: "ff", amount: "9007199254740993" },
              { assetId: "aa", amount: "3" },
            ],
          },
        },
        status: "unknown",
      },
    ] as any,
    owner,
    new Map([["ff", { tokenMetadata: { name: "Known Native", decimals: 6 } }]])
  )[0];
  mockHistory = new CardanoHistoryStore(async () => ({
    owner,
    items: [item],
    state: "stale",
    isSettled: false,
    mightHaveMore: false,
    hasDegradedItems: false,
  }));
  mockHistory.setContext({
    vaultId: "A",
    chainId: "cardano-preview",
    accountIndex: 0,
    address: "addr_test",
    revision: "1",
  });
  await mockHistory.refresh();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/activity/cardano/" + id,
              state: { ownerKey: mockHistory.captureKey, chainName: "Preview" },
            },
          ]}
        >
          <Routes>
            <Route
              path="/activity/cardano/:txId"
              element={<CardanoActivityDetails />}
            />
          </Routes>
        </MemoryRouter>
      )
    );
    expect(host.textContent).toContain("1.12491 ADA");
    expect(host.textContent).toContain("0.174301 ADA");
    expect(host.textContent).toContain("Known Native: 9007199254.740993");
    expect(host.textContent).toContain("3 raw units");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test.each([
  "address-ABA",
  "lock-ABA",
  "vault-ABA",
  "chain-ABA",
  "account-ABA",
  "config",
  "session",
])(
  "same captured details survives benign refresh and refuses repopulated %s",
  async (mode) => {
    const id = "ef".repeat(32),
      context = {
        vaultId: "A",
        chainId: "cardano-preview",
        accountIndex: 0,
        address: "addr_test",
        revision: "2:5",
      };
    const owner = {
      bootId: "boot",
      vaultId: "A",
      fullChainId: "cardano-preview",
      accountIndex: 0,
      authorityRevision: 1,
      vaultSessionEpoch: 1,
      selectionEpoch: 1,
      runtimeGeneration: 1,
      configGeneration: 1,
    };
    let response = {
      owner,
      items: [
        {
          id,
          status: "confirmed" as const,
          direction: "received" as const,
          amount: "900000",
          fee: "100000",
          assets: [
            {
              assetId: "ff",
              amount: "10",
              direction: "received" as const,
              displayName: "Native token",
              decimals: 2,
            },
          ],
        },
      ],
      state: "ready_with_data" as const,
      isSettled: true,
      mightHaveMore: false,
      hasDegradedItems: false,
    };
    mockHistory = new CardanoHistoryStore(async () => response);
    mockHistory.setContext(context);
    await mockHistory.refresh();
    const captured = mockHistory.captureKey,
      host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const route = (capture: string | undefined, key: string) => (
      <MemoryRouter
        key={key}
        initialEntries={[
          {
            pathname: "/activity/cardano/" + id,
            state: {
              ownerKey: capture,
              chainId: context.chainId,
              chainName: "Captured Preview",
              explorerTxUrl: "https://preview.example/tx/{txHash}",
            },
          },
        ]}
      >
        <Routes>
          <Route
            path="/activity/cardano/:txId"
            element={<CardanoActivityDetails />}
          />
        </Routes>
      </MemoryRouter>
    );
    try {
      await act(async () => root.render(route(captured, "original")));
      await act(async () => {
        mockHistory.setContext({ ...context, revision: "2:6" });
        await mockHistory.refresh();
      });
      expect(mockHistory.captureKey).toBe(captured);
      expect(host.textContent).toContain("Native token: 0.1");
      expect(host.textContent).toContain("0.9 ADA");
      expect(host.querySelector("a")?.href).toBe(
        "https://preview.example/tx/" + id
      );
      await act(async () => {
        if (mode === "config" || mode === "session")
          response = {
            ...response,
            owner: {
              ...owner,
              [mode === "config" ? "configGeneration" : "vaultSessionEpoch"]: 2,
            },
          };
        else if (mode === "lock-ABA") mockHistory.setContext(undefined);
        else {
          const field =
            mode === "address-ABA"
              ? "address"
              : mode === "vault-ABA"
              ? "vaultId"
              : mode === "chain-ABA"
              ? "chainId"
              : "accountIndex";
          mockHistory.setContext({
            ...context,
            [field]: field === "accountIndex" ? 1 : "different",
          });
        }
        mockHistory.setContext({ ...context, revision: "2:7" });
        await mockHistory.refresh();
      });
      expect(mockHistory.snapshot).toEqual(response);
      expect(mockHistory.captureKey).not.toBe(captured);
      expect(host.textContent).toContain("no longer available");
      expect(host.querySelector("a")).toBeNull();
      await act(async () =>
        root.render(route(mockHistory.captureKey, "new-capture"))
      );
      expect(host.textContent).toContain("Native token: 0.1");
      expect(host.querySelector("a")?.href).toBe(
        "https://preview.example/tx/" + id
      );
    } finally {
      act(() => root.unmount());
      host.remove();
      mockHistory.dispose();
    }
  }
);

test("G7 same mounted captured details hide during suspension and recover only after fresh same-owner response", async () => {
  const id = "ab".repeat(32);
  const context = {
    vaultId: "A",
    chainId: "cardano-preview",
    accountIndex: 0,
    address: "addr_test",
    revision: "1",
  };
  const response = {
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
    items: [
      {
        id,
        status: "confirmed" as const,
        direction: "received" as const,
        amount: "900000",
        assets: [
          {
            assetId: "ff",
            amount: "10",
            direction: "received" as const,
            displayName: "Native token",
            decimals: 2,
          },
        ],
      },
    ],
    state: "ready_with_data" as const,
    isSettled: true,
    mightHaveMore: false,
    hasDegradedItems: false,
  };
  let release: ((value: typeof response) => void) | undefined;
  let delay = false;
  const read = jest.fn(() =>
    delay
      ? new Promise<typeof response>((r) => {
          release = r;
        })
      : Promise.resolve(response)
  );
  mockHistory = new CardanoHistoryStore(read);
  mockHistory.setContext(context);
  await mockHistory.refresh();
  const captured = mockHistory.captureKey;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/activity/cardano/" + id,
              state: {
                ownerKey: captured,
                chainId: context.chainId,
                chainName: "Captured Preview",
                explorerTxUrl: "https://preview.example/tx/{txHash}",
              },
            },
          ]}
        >
          <Routes>
            <Route
              path="/activity/cardano/:txId"
              element={<CardanoActivityDetails />}
            />
          </Routes>
        </MemoryRouter>
      )
    );
    expect(host.textContent).toContain("Native token: 0.1");
    await act(async () => mockHistory.suspend());
    expect(host.textContent).not.toContain("Native token");
    expect(host.querySelector("a")).toBeNull();
    const calls = read.mock.calls.length;
    await act(async () => {
      await mockHistory.refresh();
      await mockHistory.refresh(true, false);
    });
    expect(read).toHaveBeenCalledTimes(calls);
    delay = true;
    await act(async () =>
      mockHistory.setContext({ ...context, revision: "2" })
    );
    expect(host.textContent).not.toContain("Native token");
    await act(async () => release?.(response));
    expect(mockHistory.captureKey).toBe(captured);
    expect(host.textContent).toContain("Native token: 0.1");
    expect(host.querySelector("a")?.href).toBe(
      "https://preview.example/tx/" + id
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    mockHistory.dispose();
  }
});
