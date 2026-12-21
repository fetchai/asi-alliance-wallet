/**
 * No per-file `@jest-environment jsdom` pragma: this suite uses the shared
 * Node test environment with the real JSDOM document provided by
 * test/jest-dom-setup.cjs (same realm as the crypto/SDK chain). A second VM
 * realm also leaked jsdom task queues across the runInBand process and could
 * crash the worker after teardown.
 */
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, Route, Routes } from "react-router";
import { BridgeHistoryView } from "./bridge-history";
import { BridgePage } from "./index";

jest.mock(
  "@layouts-v2/header-layout",
  () => ({
    HeaderLayout: ({ children }: { children: React.ReactNode }) => children,
  }),
  { virtual: true }
);
jest.mock(
  "@layouts/header-layout",
  () => ({
    HeaderLayout: ({ children }: { children: React.ReactNode }) => children,
  }),
  { virtual: true }
);
jest.mock("@assets/icon/undo.png", () => "undo", { virtual: true });
jest.mock("@assets/svg/gov-tick.svg", () => "tick", { virtual: true });
jest.mock("@assets/svg/gov-clock.svg", () => "clock", { virtual: true });
// Use the real address codec without loading unrelated signing primitives in jsdom.
jest.mock("@keplr-wallet/cosmos", () =>
  jest.requireActual("@keplr-wallet/cosmos/build/bech32")
);
jest.mock("react-intl", () => ({
  FormattedMessage: ({ id }: { id: string }) => id,
}));

type BridgeProps = { limit: string; fee?: string };
jest.mock("./ethereum-bridge", () => ({
  EthereumBridge: ({ limit, fee }: BridgeProps) => (
    <div>
      Ethereum bridge: limit {limit}, fee {fee}
    </div>
  ),
}));
jest.mock("./fetchhub-bridge", () => ({
  FetchhubBridge: ({ limit, fee }: BridgeProps) => (
    <div>
      Fetchhub bridge: limit {limit}, fee {fee}
    </div>
  ),
}));

let mockChainId: string;
const mockQueriesGet = jest.fn();
const mockGetAccount = jest.fn();
const mockEvmHistory = jest.fn();
const mockFetchHistory = jest.fn();
jest.mock("../../stores", () => ({
  useStore: () => ({
    chainStore: { current: { chainId: mockChainId } },
    queriesStore: { get: mockQueriesGet },
    accountStore: { getAccount: mockGetAccount },
  }),
}));

let container: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mountRoute(path = "/bridge") {
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/bridge" element={<BridgePage />} />
          <Route path="/bridge-history" element={<BridgeHistoryView />} />
          <Route path="/send" element={<p>Send route</p>} />
        </Routes>
      </MemoryRouter>
    )
  );
}

function status(supply: string, cap: string, fee: string, paused = false) {
  return {
    status: { supply, cap, fee, paused },
    error: undefined,
    isFetching: false,
  };
}

function setQueryFixture(paused = false, evmCap = "100000000000000000000") {
  mockQueriesGet.mockReturnValue({
    evm: {
      queryNativeFetBridge: status(
        "40000000000000000000",
        evmCap,
        "3000000000000000000",
        paused
      ),
      queryBridgeHistory: { getBridgeHistory: mockEvmHistory },
    },
    cosmwasm: {
      queryNativeFetBridge: status(
        "25000000000000000000",
        "30000000000000000000",
        "2000000000000000000"
      ),
      queryBridgeHistory: { getBridgeHistory: mockFetchHistory },
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mockChainId = "cardano-preview";
  mockGetAccount.mockReturnValue({ bech32Address: "test-address" });
  mockEvmHistory.mockReturnValue({ isFetching: false, history: [] });
  mockFetchHistory.mockReturnValue({ isFetching: false, history: [] });
  setQueryFixture();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it.each(["cardano-preview", "eip155:56", "56", "1"])(
  "keeps %s out of the native bridge query path",
  (chainId) => {
    mockChainId = chainId;
    mountRoute();

    expect(mockQueriesGet).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Bridge is not available on this network."
    );
    expect(container.textContent).toMatch(/switch to Ethereum or Fetchhub/);
    expect(container.textContent).not.toMatch(
      /Fetching Bridge details|Ethereum bridge:|Fetchhub bridge:/
    );

    const send = container.querySelector("button");
    expect(send?.textContent).toBe("Send");
    act(() => send?.click());
    expect(container.textContent).toContain("Send route");
  }
);

it.each([
  ["eip155:1", "Ethereum bridge: limit 25, fee 2"],
  ["fetchhub-4", "Fetchhub bridge: limit 5, fee 3"],
])("renders %s with the correct bridge cap and fee", (chainId, text) => {
  mockChainId = chainId;
  mountRoute();

  expect(mockQueriesGet).toHaveBeenCalledWith(chainId);
  expect(container.textContent).toContain(text);
});

it("preserves the paused and cap-reached states", () => {
  mockChainId = "eip155:1";
  setQueryFixture(true);
  mountRoute();
  expect(container.textContent).toMatch(/Bridge is currently paused/);

  act(() => root.render(null));
  setQueryFixture(false, "40000000000000000000");
  mountRoute();
  expect(container.textContent).toMatch(/Bridge cap reached/);
});

it("keeps unsupported history out of both account and query stores", () => {
  mountRoute("/bridge-history");

  expect(mockGetAccount).not.toHaveBeenCalled();
  expect(mockQueriesGet).not.toHaveBeenCalled();
  expect(container.textContent).toContain(
    "Bridge is not available on this network."
  );
});

it.each([
  ["eip155:1", mockEvmHistory, mockFetchHistory],
  ["fetchhub-4", mockFetchHistory, mockEvmHistory],
])("selects the correct history query for %s", (chainId, selected, other) => {
  mockChainId = chainId;
  mountRoute("/bridge-history");

  expect(mockQueriesGet).toHaveBeenCalledWith(chainId);
  expect(selected).toHaveBeenCalledWith("test-address");
  expect(other).not.toHaveBeenCalled();
  expect(container.textContent).toContain("search.no-result-found");
});
