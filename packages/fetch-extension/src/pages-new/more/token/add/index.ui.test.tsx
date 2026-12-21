import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";

let mockStore: any;
const mockNavigate = jest.fn();
const mockClose = jest.fn();
const mockNotification = jest.fn();
const mockCleanup: { current?: () => void } = {};
// Load the exact production token/interaction exports without the unrelated
// background root, whose Cardano SDK chooses browser-only ESM under jsdom.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../../../background/src/token-cw20/messages"),
  ...jest.requireActual(
    "../../../../../../background/src/token-erc20/messages"
  ),
  ...jest.requireActual(
    "../../../../../../background/src/interaction/messages"
  ),
  ...jest.requireActual(
    "../../../../../../background/src/interaction/foreground"
  ),
}));
jest.mock("../../../../config", () => ({
  TXNTYPE: { createSecret20ViewingKey: "createSecret20ViewingKey" },
}));
jest.mock("../../../../stores", () => ({ useStore: () => mockStore }));
jest.mock("react-router", () => ({
  ...jest.requireActual("react-router"),
  useNavigate: () => mockNavigate,
}));
jest.mock("@keplr-wallet/hooks", () => ({
  useInteractionInfo: (cleanup: () => void) => {
    mockCleanup.current = cleanup;
    return { interaction: false, interactionInternal: false };
  },
}));
jest.mock(
  "@components-v2/buttons/button",
  () => ({
    ButtonV2: ({ children, disabled }: any) => (
      <button disabled={disabled} type="submit">
        {children}
      </button>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components-v2/form",
  () => ({
    Input: React.forwardRef(function TestInput(
      { formGroupClassName, error, text, ...props }: any,
      ref: any
    ) {
      void formGroupClassName;
      void text;
      return (
        <React.Fragment>
          <input {...props} ref={ref} />
          <span>{error}</span>
        </React.Fragment>
      );
    }),
  }),
  { virtual: true }
);
jest.mock(
  "@components/loading-indicator",
  () => ({ useLoadingIndicator: () => ({ setIsLoading: () => {} }) }),
  { virtual: true }
);
jest.mock(
  "@components/notification",
  () => ({ useNotification: () => ({ push: mockNotification }) }),
  { virtual: true }
);
jest.mock(
  "@layouts-v2/header-layout",
  () => ({ HeaderLayout: ({ children }: any) => <main>{children}</main> }),
  { virtual: true }
);
jest.mock(
  "@utils/side-panel",
  () => ({ handleExternalInteractionWithNoProceedNext: () => mockClose() }),
  { virtual: true }
);
jest.mock(
  "@utils/filters",
  () => jest.requireActual("../../../../utils/filters"),
  { virtual: true }
);

import { TextEncoder, TextDecoder } from "util";
Object.assign(globalThis, {
  TextEncoder,
  TextDecoder,
  Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor,
});
const { Bech32Address } = jest.requireActual("@keplr-wallet/cosmos");
import { AddTokenPage } from "./index";
const address = "0x1111111111111111111111111111111111111111";
function suggestion(chainId: any = "eip155:2", id = "request-1") {
  return { id, data: { chainId, contractAddress: address } };
}
function fixture(waiting: any = suggestion(), secret = false) {
  const chains = [
    "eip155:1",
    "eip155:2",
    "eip155:3",
    "secret-1",
    "cardano-preprod",
    "dorado-1",
  ].map((chainId) => ({
    chainId,
    bech32Config: {
      bech32PrefixAccAddr: chainId === "secret-1" ? "secret" : "fetch",
    },
    evm: chainId.startsWith("eip155:") ? { chainId: 1 } : undefined,
    features: chainId.startsWith("cardano")
      ? ["cardano"]
      : chainId === "secret-1"
      ? ["secretwasm"]
      : [],
    currencies: [],
  }));
  const chainStore = observable(
    {
      current: chains[0],
      chainInfos: chains,
      getChain: (id: string) => chains.find((c) => c.chainId === id),
      selectChain: jest.fn(),
      selectChainAndPersist: jest.fn(),
    },
    { getChain: false, selectChain: false, selectChainAndPersist: false }
  );
  const keyRingStore = observable({
    status: "unlocked",
    selectedKeyInfo: { id: "public-wallet-1" },
  });
  const token = observable({
    tokenInfo: { name: "public-token", symbol: "TKN", decimals: 6 },
    isFetching: false,
  });
  let resolveKey: (value: string) => void = () => {};
  let rejectKey: (error: Error) => void = () => {};
  const keyPromise = new Promise<string>((resolve, reject) => {
    resolveKey = resolve;
    rejectKey = reject;
  });
  const create = jest.fn((_a, _b, _c, _d, callback) => {
    void keyPromise.then(
      (value) => callback(undefined, value),
      () => {}
    );
    return keyPromise.then(() => undefined);
  });
  const account = observable(
    {
      walletStatus: "NotInit",
      isReadyToSendTx: true,
      txTypeInProgress: "",
      init: jest.fn(),
      secret: { createSecret20ViewingKey: create },
    },
    { init: false, secret: false }
  );
  const accountReads: string[] = [];
  const queryReads: string[] = [];
  const tokensStore = observable(
    {
      waitingSuggestedToken: waiting,
      addToken: jest.fn(async () => {}),
      approveSuggestedTokenWithProceedNext: jest.fn(
        async (_id, _currency, after) => {
          await after(false);
        }
      ),
      rejectSuggestedToken: jest.fn(async (_id, after) => {
        await after(false);
      }),
      rejectAllSuggestedTokens: jest.fn(),
    },
    {
      addToken: false,
      approveSuggestedTokenWithProceedNext: false,
      rejectSuggestedToken: false,
      rejectAllSuggestedTokens: false,
    }
  );
  mockStore = {
    chainStore,
    keyRingStore,
    tokensStore,
    accountStore: {
      getAccount: (id: string) => {
        accountReads.push(id);
        return account;
      },
    },
    queriesStore: {
      get: (id: string) => {
        queryReads.push(id);
        const query = { getQueryContract: () => token };
        return {
          evm: { queryErc20Metadata: query },
          cosmwasm: { querycw20ContractInfo: query },
          secret: { querySecret20ContractInfo: query },
        };
      },
    },
    analyticsStore: { logEvent: jest.fn() },
  };
  if (secret)
    runInAction(() => {
      tokensStore.waitingSuggestedToken = suggestion("secret-1");
    });
  return {
    chains,
    chainStore,
    keyRingStore,
    tokensStore,
    account,
    token,
    accountReads,
    queryReads,
    create,
    resolveKey,
    rejectKey,
  };
}
let host: HTMLDivElement;
let root: Root;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
async function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <IntlProvider locale="en" messages={{}} onError={() => {}}>
          <AddTokenPage />
        </IntlProvider>
      </MemoryRouter>
    );
  });
}
async function submit() {
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}
function input(value: string, index = 0) {
  const element = host.querySelectorAll("input")[index];
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  jest.clearAllMocks();
});

describe("mounted exported actual AddTokenPage", () => {
  it("request B survives selected A→C for accounts/query/write with zero authority mutation", async () => {
    const f = fixture();
    await mount();
    await act(async () => {
      runInAction(() => {
        f.chainStore.current = f.chains[2];
      });
    });
    expect(new Set(f.accountReads)).toEqual(new Set(["eip155:2"]));
    expect(new Set(f.queryReads)).toEqual(new Set(["eip155:2"]));
    await submit();
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).toHaveBeenCalledWith(
      "request-1",
      expect.objectContaining({ type: "erc20", contractAddress: address }),
      expect.any(Function),
      { expectedChainId: "eip155:2" }
    );
    expect(f.chainStore.selectChain).not.toHaveBeenCalled();
    expect(f.chainStore.selectChainAndPersist).not.toHaveBeenCalled();
    expect(f.tokensStore.addToken).not.toHaveBeenCalled();
  });
  it.each([undefined, null, "unknown-1", "cardano-preprod"])(
    "unsupported/malformed request %p cannot query or approve, bound reject remains",
    async (chainId) => {
      const f = fixture(suggestion(chainId));
      if (chainId === undefined)
        runInAction(() => {
          delete f.tokensStore.waitingSuggestedToken.data.chainId;
        });
      await mount();
      expect(f.queryReads).toEqual([]);
      expect(
        host.querySelector('button[type="submit"]')!.hasAttribute("disabled")
      ).toBe(true);
      await act(async () => {
        (
          host.querySelector('button[type="button"]') as HTMLButtonElement
        ).click();
      });
      expect(f.tokensStore.rejectSuggestedToken).toHaveBeenCalledWith(
        "request-1",
        expect.any(Function),
        { expectedChainId: chainId }
      );
      expect(
        f.tokensStore.approveSuggestedTokenWithProceedNext
      ).not.toHaveBeenCalled();
    }
  );
  it("manual ERC20 uses active chain without account readiness", async () => {
    const f = fixture(null);
    runInAction(() => {
      f.account.isReadyToSendTx = false;
    });
    await mount();
    await act(async () => {
      input(address);
    });
    await submit();
    expect(f.tokensStore.addToken).toHaveBeenCalledWith(
      "eip155:1",
      expect.objectContaining({ type: "erc20" })
    );
  });
  it("request-chain duplicate disables submit", async () => {
    const f = fixture();
    (f.chains[1].currencies as any[]).push({ contractAddress: address });
    await mount();
    expect(
      host.querySelector('button[type="submit"]')!.hasAttribute("disabled")
    ).toBe(true);
    await submit();
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).not.toHaveBeenCalled();
  });
  it("Secret20 initializes request account and requires readiness for key creation", async () => {
    const f = fixture(undefined, true);
    runInAction(() => {
      f.account.isReadyToSendTx = false;
    });
    await mount();
    expect(f.account.init).toHaveBeenCalled();
    expect(new Set(f.accountReads)).toEqual(new Set(["secret-1"]));
    expect(
      host.querySelector('button[type="submit"]')!.hasAttribute("disabled")
    ).toBe(true);
  });
  it.each(["replacement", "chain", "wallet", "lock", "missing"])(
    "Secret20 continuation cannot act after %s drift",
    async (change) => {
      const f = fixture(undefined, true);
      await mount();
      // Public valid Secret address; validation uses actual Bech32Address below.
      await act(async () => {
        runInAction(() => {
          f.tokensStore.waitingSuggestedToken.data.contractAddress =
            new Bech32Address(new Uint8Array(20)).toBech32("secret");
        });
      });
      await submit();
      expect(f.create).toHaveBeenCalledTimes(1);
      await act(async () => {
        runInAction(() => {
          if (change === "replacement")
            f.tokensStore.waitingSuggestedToken = suggestion(
              "secret-1",
              "replacement"
            );
          if (change === "chain")
            f.tokensStore.waitingSuggestedToken.data.chainId = "eip155:3";
          if (change === "wallet")
            f.keyRingStore.selectedKeyInfo = { id: "public-wallet-2" };
          if (change === "lock") f.keyRingStore.status = "locked";
          if (change === "missing") f.tokensStore.waitingSuggestedToken = null;
        });
        f.resolveKey("public-viewing-key");
        await Promise.resolve();
      });
      expect(
        f.tokensStore.approveSuggestedTokenWithProceedNext
      ).not.toHaveBeenCalled();
      expect(f.tokensStore.rejectSuggestedToken).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    }
  );
  it("lawful Cosmos request validates request prefix and approves CW20 without ready account", async () => {
    const f = fixture(suggestion("dorado-1"));
    const contract = new Bech32Address(new Uint8Array(20)).toBech32("fetch");
    runInAction(() => {
      f.tokensStore.waitingSuggestedToken.data.contractAddress = contract;
      f.account.isReadyToSendTx = false;
    });
    await mount();
    await submit();
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).toHaveBeenCalledWith(
      "request-1",
      expect.objectContaining({ type: "cw20", contractAddress: contract }),
      expect.any(Function),
      { expectedChainId: "dorado-1" }
    );
  });
  it("manual Cosmos uses selected Cosmos projection", async () => {
    const f = fixture(null);
    runInAction(() => {
      f.chainStore.current = f.chains[5];
      f.account.isReadyToSendTx = false;
    });
    await mount();
    await act(async () => {
      input(new Bech32Address(new Uint8Array(20)).toBech32("fetch"));
    });
    await submit();
    expect(f.tokensStore.addToken).toHaveBeenCalledWith(
      "dorado-1",
      expect.objectContaining({ type: "cw20" })
    );
  });
  it("lawful request reject uses captured chain without blanket cleanup", async () => {
    const f = fixture();
    await mount();
    await act(async () => {
      (
        host.querySelector('button[type="button"]') as HTMLButtonElement
      ).click();
    });
    expect(f.tokensStore.rejectSuggestedToken).toHaveBeenCalledWith(
      "request-1",
      expect.any(Function),
      { expectedChainId: "eip155:2" }
    );
    expect(f.tokensStore.rejectAllSuggestedTokens).not.toHaveBeenCalled();
  });
  it("cleanup cannot reject a replacement rendered before unmount", async () => {
    const f = fixture();
    await mount();
    await act(async () => {
      runInAction(() => {
        f.tokensStore.waitingSuggestedToken = suggestion(
          "eip155:3",
          "replacement"
        );
      });
    });
    await act(async () => {
      mockCleanup.current?.();
    });
    expect(f.tokensStore.rejectSuggestedToken).not.toHaveBeenCalled();
  });
  it("Secret20 success uses captured request after async creation", async () => {
    const f = fixture(undefined, true);
    runInAction(() => {
      f.tokensStore.waitingSuggestedToken.data.contractAddress =
        new Bech32Address(new Uint8Array(20)).toBech32("secret");
    });
    await mount();
    await submit();
    expect(f.create).toHaveBeenCalledTimes(1);
    await act(async () => {
      f.resolveKey("public-viewing-key");
      await Promise.resolve();
    });
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).toHaveBeenCalledWith(
      "request-1",
      expect.objectContaining({
        type: "secret20",
        viewingKey: "public-viewing-key",
      }),
      expect.any(Function),
      { expectedChainId: "secret-1" }
    );
  });
  it.each([false, true])(
    "Secret20 failure cleanup is captured (replacement=%s)",
    async (replace) => {
      const f = fixture(undefined, true);
      runInAction(() => {
        f.tokensStore.waitingSuggestedToken.data.contractAddress =
          new Bech32Address(new Uint8Array(20)).toBech32("secret");
      });
      await mount();
      await submit();
      expect(f.create).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (replace)
          runInAction(() => {
            f.tokensStore.waitingSuggestedToken = suggestion(
              "secret-1",
              "replacement"
            );
          });
        f.rejectKey(Error("synthetic failure"));
        await Promise.resolve();
      });
      if (replace) {
        expect(f.tokensStore.rejectSuggestedToken).not.toHaveBeenCalled();
        expect(mockNavigate).not.toHaveBeenCalled();
      } else
        expect(f.tokensStore.rejectSuggestedToken).toHaveBeenCalledWith(
          "request-1",
          expect.any(Function),
          { expectedChainId: "secret-1" }
        );
      expect(f.tokensStore.rejectAllSuggestedTokens).not.toHaveBeenCalled();
    }
  );
  it("Secret20 import does not require transaction readiness", async () => {
    const f = fixture(undefined, true);
    runInAction(() => {
      f.tokensStore.waitingSuggestedToken.data.contractAddress =
        new Bech32Address(new Uint8Array(20)).toBech32("secret");
      f.account.isReadyToSendTx = false;
    });
    await mount();
    await act(async () => {
      (
        host.querySelector('input[type="checkbox"]') as HTMLInputElement
      ).click();
    });
    await act(async () => {
      input("existing-public-key", 4);
    });
    await submit();
    expect(f.create).not.toHaveBeenCalled();
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).toHaveBeenCalledWith(
      "request-1",
      expect.objectContaining({
        type: "secret20",
        viewingKey: "existing-public-key",
      }),
      expect.any(Function),
      { expectedChainId: "secret-1" }
    );
  });
  it.each(["manual-to-request", "request-to-manual"])(
    "validation continuation closes %s crossover",
    async (direction) => {
      const f = fixture(
        direction === "manual-to-request" ? null : suggestion()
      );
      await mount();
      if (direction === "manual-to-request")
        await act(async () => {
          input(address);
        });
      await act(async () => {
        host
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          );
        runInAction(() => {
          f.tokensStore.waitingSuggestedToken =
            direction === "manual-to-request" ? suggestion() : null;
        });
        await Promise.resolve();
      });
      expect(f.tokensStore.addToken).not.toHaveBeenCalled();
      expect(
        f.tokensStore.approveSuggestedTokenWithProceedNext
      ).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    }
  );

  it.each(["approve", "reject"])(
    "mounted page reaches actual TokensStore/InteractionStore/Router %s",
    async (action) => {
      const f = fixture();
      const { TokensStore } = jest.requireActual(
        "../../../../../../stores-core/src/core/tokens"
      );
      const { InteractionStore } = jest.requireActual(
        "../../../../../../stores-core/src/core/interaction/interaction"
      );
      const { InteractionService } = jest.requireActual(
        "../../../../../../background/src/interaction/service"
      );
      const { init } = jest.requireActual(
        "../../../../../../background/src/interaction/init"
      );
      const { Router }: typeof import("@keplr-wallet/router") =
        jest.requireActual("@keplr-wallet/router");
      const { ExtensionGuards } = jest.requireActual(
        "@keplr-wallet/router-extension"
      );
      class ConnectedRouter extends Router {
        protected attachHandler() {}
        protected detachHandler() {}
        send(msg: any) {
          return this.handleMessage(
            {
              type: msg.type(),
              msg: {
                ...JSON.parse(JSON.stringify(msg)),
                origin: "https://public.example",
              },
            },
            { id: "public-fixture", url: "https://public.example" }
          );
        }
      }
      const router = new ConnectedRouter((sender: any) => ({
        sender,
        isInternalMsg: true,
        requestInteraction: async () => {
          throw Error("unexpected native interaction");
        },
      }));
      router.addGuard(ExtensionGuards.checkMessageIsInternal);
      router.addGuard(ExtensionGuards.checkOriginIsValid);
      const service = new InteractionService(
        { sendMessage: async () => undefined },
        {}
      );
      const original = {
        ...suggestion(),
        type: "suggest-token-erc20",
        isInternal: false,
      };
      const approved = jest.fn();
      const rejected = jest.fn();
      service.waitingMap.set(original.id, original);
      service.resolverMap.set(original.id, {
        onApprove: approved,
        onReject: rejected,
      });
      init(router, service);
      await router.listen("background");
      const trace: any[] = [];
      const requester = {
        sendMessage: async (_port: string, msg: any) => {
          trace.push(msg);
          if (
            msg.type() === "GetAllTokenInfosMsg" ||
            msg.type() === "GetAllERC20TokenInfosMsg"
          )
            return {};
          return router.send(msg);
        },
      };
      const interaction = new InteractionStore(
        new ConnectedRouter((sender: any) => ({
          sender,
          isInternalMsg: true,
          requestInteraction: async () => {
            throw Error("unexpected native interaction");
          },
        })),
        requester
      );
      await interaction.init();
      const tokens = new TokensStore(
        { addEventListener: () => {} },
        requester,
        { chainInfos: [], modularChainInfoImpls: [] },
        {},
        f.keyRingStore,
        interaction
      );
      await tokens.init();
      mockStore.tokensStore = tokens;
      await mount();
      if (action === "approve") {
        // A second click is handled by the actual InteractionStore obsolete flag.
        await act(async () => {
          for (let i = 0; i < 2; i++)
            host
              .querySelector("form")!
              .dispatchEvent(
                new Event("submit", { bubbles: true, cancelable: true })
              );
          await new Promise((resolve) => setTimeout(resolve, 150));
        });
        expect(approved).toHaveBeenCalledTimes(1);
        expect(approved).toHaveBeenCalledWith(
          expect.objectContaining({ type: "erc20", contractAddress: address })
        );
        expect(rejected).not.toHaveBeenCalled();
      } else {
        await act(async () => {
          (
            host.querySelector('button[type="button"]') as HTMLButtonElement
          ).click();
          await new Promise((resolve) => setTimeout(resolve, 150));
        });
        expect(rejected).toHaveBeenCalledTimes(1);
        expect(approved).not.toHaveBeenCalled();
      }
      expect(
        trace
          .filter(
            (m) =>
              m.type() ===
              (action === "approve"
                ? "approve-interaction"
                : "reject-interaction")
          )
          .map((m) => m.id)
      ).toEqual(["request-1"]);
      expect(f.chainStore.selectChain).not.toHaveBeenCalled();
      expect(f.chainStore.selectChainAndPersist).not.toHaveBeenCalled();
    }
  );

  it.each(["approve", "reject"])(
    "late %s completion cannot navigate over replacement",
    async (action) => {
      const f = fixture();
      let after: ((next: boolean) => void) | undefined;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const method =
        action === "approve"
          ? f.tokensStore.approveSuggestedTokenWithProceedNext
          : f.tokensStore.rejectSuggestedToken;
      method.mockImplementation(async (...args: any[]) => {
        after = args[action === "approve" ? 2 : 1];
        await pending;
        after?.(false);
      });
      await mount();
      if (action === "approve") await submit();
      else
        await act(async () => {
          (
            host.querySelector('button[type="button"]') as HTMLButtonElement
          ).click();
        });
      expect(method).toHaveBeenCalledTimes(1);
      await act(async () => {
        runInAction(() => {
          f.tokensStore.waitingSuggestedToken = suggestion(
            "eip155:3",
            "replacement"
          );
        });
        release();
        await Promise.resolve();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockClose).not.toHaveBeenCalled();
    }
  );
  it("request prefix validation rejects selected-chain address", async () => {
    const f = fixture(suggestion("dorado-1"));
    runInAction(() => {
      f.tokensStore.waitingSuggestedToken.data.contractAddress =
        new Bech32Address(new Uint8Array(20)).toBech32("secret");
    });
    await mount();
    await submit();
    expect(
      f.tokensStore.approveSuggestedTokenWithProceedNext
    ).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it.each(["wallet", "lock"])(
    "manual validation continuation cannot write after %s change",
    async (change) => {
      const f = fixture(null);
      await mount();
      await act(async () => {
        input(address);
      });
      await act(async () => {
        host
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          );
        runInAction(() => {
          if (change === "wallet")
            f.keyRingStore.selectedKeyInfo = { id: "public-wallet-2" };
          else f.keyRingStore.status = "locked";
        });
        await Promise.resolve();
      });
      expect(f.tokensStore.addToken).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    }
  );
});
