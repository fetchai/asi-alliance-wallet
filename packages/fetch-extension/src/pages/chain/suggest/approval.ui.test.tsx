import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { ChainSuggestedPage } from "./index";

let mockStore: ReturnType<typeof fixture>;
const mockNavigate = jest.fn();
const mockClose = jest.fn();
const mockLoading = jest.fn();
const mockBroadcast = jest.fn();

jest.mock("../../../stores", () => ({ useStore: () => mockStore }));
jest.mock("react-router", () => ({ useNavigate: () => mockNavigate }));
jest.mock("@keplr-wallet/hooks", () => ({
  useInteractionInfo: () => ({ interaction: true, interactionInternal: false }),
}));
jest.mock(
  "@layouts/empty-layout",
  () => ({
    EmptyLayout: ({ children }: React.PropsWithChildren) => (
      <main>{children}</main>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components/tooltip",
  () => ({ ToolTip: ({ children }: React.PropsWithChildren) => children }),
  { virtual: true }
);
jest.mock(
  "@components/icon",
  () => ({ GithubIcon: () => null, InformationCircleOutline: () => null }),
  { virtual: true }
);
jest.mock(
  "@components-v2/buttons/button",
  () => ({
    ButtonV2: ({
      text,
      onClick,
      disabled,
    }: {
      text: React.ReactNode;
      onClick: React.MouseEventHandler;
      disabled?: boolean;
    }) => (
      <button type="button" onClick={onClick} disabled={disabled}>
        {text}
      </button>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components/loading-indicator",
  () => ({ useLoadingIndicator: () => ({ setIsLoading: mockLoading }) }),
  { virtual: true }
);
jest.mock(
  "@utils/side-panel",
  () => ({ handleExternalInteractionWithNoProceedNext: () => mockClose() }),
  { virtual: true }
);
jest.mock(
  "@utils/global-events",
  () => ({
    dispatchGlobalEventExceptSelf: (event: string) => mockBroadcast(event),
  }),
  { virtual: true }
);

const request = {
  id: "request-a",
  data: {
    chainInfo: { chainId: "cosmos-test-1", chainName: "Cosmos Test" },
    origin: "https://public.example",
  },
};

function fixture(fail: boolean) {
  const queue = observable({ current: request as typeof request | undefined });
  let finish!: () => void;
  const completion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    finish,
    chainSuggestStore: {
      get waitingSuggestedChainInfo() {
        return queue.current;
      },
      waitingSuggestedChainInfos: [
        request,
        { ...request, id: "duplicate" },
        {
          ...request,
          id: "other-origin",
          data: { ...request.data, origin: "https://other.example" },
        },
        {
          ...request,
          id: "other-version",
          data: {
            ...request.data,
            chainInfo: { ...request.data.chainInfo, chainId: "cosmos-test-2" },
          },
        },
      ],
      getCommunityChainInfo: () => ({ isLoading: false, chainInfo: undefined }),
      proceedAfterApprovalFailure: jest.fn().mockReturnValue(true),
      approveWithProceedNext: jest.fn(async (_id, _response, afterFn) => {
        await completion;
        runInAction(() => {
          queue.current = undefined;
        });
        if (fail) throw new Error("synthetic private failure");
        await afterFn(false);
      }),
    },
    analyticsStore: { logEvent: jest.fn() },
    uiConfigStore: { isDeveloper: false },
    permissionStore: { isObsoleteInteractionApproved: () => false },
    chainStore: {
      syncNetworkProjection: jest.fn().mockResolvedValue("applied"),
      selectChain: jest.fn(),
      saveLastViewChainId: jest.fn(),
    },
    keyRingStore: {
      refreshKeyRingStatus: jest.fn().mockResolvedValue(undefined),
    },
  };
}

const messages = Object.fromEntries(
  [
    "title",
    "tooltip",
    "button.reject",
    "button.approve",
    "approve-info.title",
    "approve-info.content",
    "approve-info.link",
  ].map((key) => [`chain.suggested.${key}`, key])
);

it.each([false, true])(
  "waits for completion and cleans up on failure=%s",
  async (fail) => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockStore = fixture(fail);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    try {
      await act(async () => {
        root.render(
          <IntlProvider locale="en" messages={messages}>
            <ChainSuggestedPage />
          </IntlProvider>
        );
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      const approve = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "button.approve"
      );
      expect(approve).toBeDefined();
      await act(async () => {
        approve?.click();
        approve?.click();
      });
      expect(
        mockStore.chainSuggestStore.approveWithProceedNext
      ).toHaveBeenCalledWith(
        ["request-a", "duplicate"],
        expect.objectContaining({ chainId: "cosmos-test-1" }),
        expect.any(Function)
      );
      expect(
        mockStore.chainSuggestStore.approveWithProceedNext
      ).toHaveBeenCalledTimes(1);
      expect(mockLoading).toHaveBeenLastCalledWith(
        "chain-suggest-switch",
        true
      );
      expect(mockStore.chainStore.syncNetworkProjection).not.toHaveBeenCalled();
      expect(mockClose).not.toHaveBeenCalled();

      await act(async () => {
        mockStore.finish();
      });
      expect(mockLoading).toHaveBeenLastCalledWith(
        "chain-suggest-switch",
        false
      );
      expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
      expect(mockStore.chainStore.saveLastViewChainId).not.toHaveBeenCalled();
      if (fail) {
        expect(host.querySelector("[role=alert]")?.textContent).toBe(
          "Could not complete network approval."
        );
        expect(host.textContent).not.toContain("synthetic private failure");
        expect(mockBroadcast).not.toHaveBeenCalled();
        expect(mockClose).not.toHaveBeenCalled();
        await act(async () => {
          host.querySelector("button")?.click();
        });
        expect(
          mockStore.chainSuggestStore.proceedAfterApprovalFailure
        ).toHaveBeenCalledTimes(1);
        expect(mockNavigate).not.toHaveBeenCalled();
      } else {
        expect(
          mockStore.chainStore.syncNetworkProjection
        ).toHaveBeenCalledTimes(1);
        expect(mockBroadcast).toHaveBeenCalledWith(
          "keplr_suggested_chain_added"
        );
        expect(mockClose).toHaveBeenCalledTimes(1);
        expect(host.querySelector("[role=alert]")).toBeNull();
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      jest.useRealTimers();
      Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    }
  }
);
