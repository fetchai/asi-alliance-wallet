import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { ApproveSwitchChainPage } from "./index";

let mockStore: ReturnType<typeof fixture>;
const mockClose = jest.fn();
const mockNavigate = jest.fn();
jest.mock("../../stores", () => ({ useStore: () => mockStore }));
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
jest.mock("@components/icon", () => ({ GithubIcon: () => null }), {
  virtual: true,
});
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
  "@utils/side-panel",
  () => ({
    handleExternalInteractionWithNoProceedNext: () => mockClose(),
  }),
  { virtual: true }
);
jest.mock("@assets/png/White-black-circle.png", () => "logo.png", {
  virtual: true,
});

const request = {
  id: "switch-request",
  data: { chainId: "cardano-preview", origin: "https://public.example" },
};
const messages = {
  "chain.switch.title": "Switch",
  "chain.switch.tooltip": "Tooltip",
  "chain.switch.paragraph": "Change network",
  "chain.suggested.community-driven": "Community",
  "chain.suggested.button.reject": "Reject",
  "chain.suggested.button.approve": "Approve",
};

function fixture(fail: boolean) {
  const queue = observable({ current: request as typeof request | undefined });
  let finish!: () => void;
  const completion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    finish,
    analyticsStore: { logEvent: jest.fn() },
    chainStore: { selectChain: jest.fn(), saveLastViewChainId: jest.fn() },
    chainSwitchStore: {
      get waitingSuggestedChainId() {
        return queue.current;
      },
      isLoading: false,
      proceedAfterApprovalFailure: jest.fn().mockReturnValue(true),
      approve: jest.fn(async (_id, _chainId, afterFn) => {
        await completion;
        runInAction(() => {
          queue.current = undefined;
        });
        if (fail) throw new Error("private synthetic commit failure");
        afterFn(false);
      }),
    },
  };
}

it.each([false, true])(
  "awaits durable switch before closing, failure=%s",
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
            <ApproveSwitchChainPage />
          </IntlProvider>
        );
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      const approve = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Approve"
      );
      expect(approve).toBeDefined();
      await act(async () => {
        approve?.click();
      });
      expect(mockStore.chainSwitchStore.approve).toHaveBeenCalledWith(
        "switch-request",
        "cardano-preview",
        expect.any(Function)
      );
      expect(mockClose).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();

      await act(async () => {
        mockStore.finish();
      });
      expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
      expect(mockStore.chainStore.saveLastViewChainId).not.toHaveBeenCalled();
      if (fail) {
        expect(host.querySelector("[role=alert]")?.textContent).toBe(
          "Could not switch networks."
        );
        expect(host.textContent).not.toContain(
          "private synthetic commit failure"
        );
        expect(mockClose).not.toHaveBeenCalled();
        await act(async () => {
          host.querySelector("button")?.click();
        });
        expect(
          mockStore.chainSwitchStore.proceedAfterApprovalFailure
        ).toHaveBeenCalledTimes(1);
        expect(mockNavigate).not.toHaveBeenCalled();
      } else {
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
