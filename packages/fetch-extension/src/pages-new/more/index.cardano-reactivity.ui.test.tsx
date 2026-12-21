/** @jest-environment jsdom */
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter, useLocation } from "react-router";
import { observable, runInAction } from "mobx";

const chainStore = observable({
  current: { chainId: "cosmoshub-4", features: [] as string[] },
  chainInfos: [],
});
const store = {
  chainStore,
  analyticsStore: { logEvent: jest.fn() },
  keyRingStore: {},
  accountStore: { getAccount: () => ({}) },
  uiConfigStore: { platform: "chrome" },
};
jest.mock("../../stores", () => ({ useStore: () => store }));
jest.mock(
  "@layouts-v2/header-layout",
  () => ({
    HeaderLayout: ({ children }: React.PropsWithChildren<unknown>) => (
      <div data-testid="actual-more-shell">{children}</div>
    ),
  }),
  { virtual: true }
);
jest.mock("@components-v2/card", () => ({ Card: () => null }), {
  virtual: true,
});
jest.mock("./side-panel", () => ({ SidePanelToggle: () => null }));
jest.mock("./token/moonpay/utils", () => ({
  moonpaySupportedTokensByChainId: () => [],
}));
jest.mock("@utils/filters", () => ({ isPureEvmChain: () => false }), {
  virtual: true,
});
jest.mock(
  "@utils/moonpay-currency",
  () => ({
    useMoonpayCurrency: () => ({ data: [] }),
    checkAddressIsBuySellWhitelisted: () => false,
  }),
  { virtual: true }
);
jest.mock(
  "@utils/side-panel",
  () => ({ isRunningInSidePanel: () => false, toggleSidePanel: jest.fn() }),
  { virtual: true }
);
jest.mock(
  "@components/confirm",
  () => ({ useConfirm: () => ({ confirm: async () => false }) }),
  { virtual: true }
);
jest.mock("../../config.ui.var", () => ({ CHAIN_ID_FETCHHUB: "fetchhub-4" }));
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("@keplr-wallet/background/build/cardano/messages"),
  GetSidePanelEnabledMsg: class {},
  GetSidePanelIsSupportedMsg: class {},
}));
jest.mock("@keplr-wallet/cardano", () => ({
  ...jest.requireActual("@keplr-wallet/common/build/network-family"),
  ...jest.requireActual("@keplr-wallet/cardano/build/utils/ui-error-contract"),
}));
jest.mock("@keplr-wallet/router-extension", () => ({
  InExtensionMessageRequester: class {
    sendMessage() {
      return Promise.resolve({ supported: false, enabled: false });
    }
  },
}));

// Only unrelated card artwork is replaced. MorePage and its actual settings link execute unchanged.
for (const asset of [
  "sidepanel",
  "security",
  "ibc-transfer-v2",
  "bridge",
  "plus-minus",
  "voting-power",
  "manage-tokens",
  "signature-doc",
  "at",
  "currency",
  "language",
  "guide",
  "chain-list-access",
  "notification",
  "fns",
  "axl-bridge",
  "wallet-version",
  "sign-out",
]) {
  jest.doMock(`@assets/svg/wireframe/${asset}.svg`, () => "", {
    virtual: true,
  });
}
const { MorePage } = jest.requireActual<typeof import("./index")>("./index");
const Location = () => <output>{useLocation().pathname}</output>;
const settle = async () => {
  for (let i = 0; i < 5; ++i)
    await act(async () => {
      await Promise.resolve();
    });
};

it("actual More follows Cosmos to Cardano and back without remount and keeps the canonical settings route", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const settings = () =>
    Array.from(element.querySelectorAll("button")).filter(
      (button) => button.textContent === "Blockfrost API settings"
    );
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/more"]}>
          <MorePage />
          <Location />
        </MemoryRouter>
      );
    });
    await settle();
    const shell = element.querySelector('[data-testid="actual-more-shell"]');
    expect(shell).not.toBeNull();
    expect(settings()).toHaveLength(0);
    await act(async () => {
      runInAction(() => {
        chainStore.current = {
          chainId: "cardano-preview",
          features: ["cardano"],
        };
      });
    });
    expect(settings()).toHaveLength(1);
    expect(element.querySelector('[data-testid="actual-more-shell"]')).toBe(
      shell
    );
    await act(async () => {
      runInAction(() => {
        chainStore.current = { chainId: "cosmoshub-4", features: [] };
      });
    });
    expect(settings()).toHaveLength(0);
    expect(element.querySelector('[data-testid="actual-more-shell"]')).toBe(
      shell
    );
    await act(async () => {
      runInAction(() => {
        chainStore.current = {
          chainId: "cardano-preview",
          features: ["cardano"],
        };
      });
    });
    await act(async () => {
      settings()[0].click();
    });
    expect(element.querySelector("output")?.textContent).toBe(
      "/more/cardano/blockfrost-api"
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
