/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node"]}
 */
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { TextEncoder, TextDecoder } from "util";
import { webcrypto } from "crypto";
Object.assign(globalThis, {
  TextEncoder,
  TextDecoder,
  IS_REACT_ACT_ENVIRONMENT: true,
  Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor,
});
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
let mockStore: any;
let mockPreSign: () => Promise<Uint8Array | undefined> = async () => undefined;
const mockHookChains: string[] = [];
// Block-reason suites inject the fee-side financial boundary per test.
let feeBoundary: {
  error?: Error;
  fee?: {
    amount: { denom: string; amount: string }[];
    currency: {
      coinDenom: string;
      coinMinimalDenom: string;
      coinDecimals: number;
    };
  };
  sender?: string;
} = {};
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/src/interaction/messages"),
  ...jest.requireActual("../../../../background/src/interaction/foreground"),
  ...jest.requireActual("../../../../background/src/side-panel/messages"),
}));
jest.mock("@keplr-wallet/stores", () =>
  jest.requireActual("../../../../stores/src/common/interfaces/erc20")
);
jest.mock("../../stores", () => ({ useStore: () => mockStore }));
jest.mock("../../languages", () => ({
  useLanguage: () => ({ fiatCurrency: "usd" }),
}));
jest.mock(
  "@hooks/interaction",
  () => jest.requireActual("../../hooks/interaction"),
  { virtual: true }
);
jest.mock(
  "@hooks/use-unmount",
  () => jest.requireActual("../../hooks/use-unmount"),
  { virtual: true }
);
jest.mock("@utils/filters", () => jest.requireActual("../../utils/filters"), {
  virtual: true,
});
jest.mock(
  "@utils/side-panel",
  () => ({ handleExternalInteractionWithNoProceedNext: jest.fn() }),
  { virtual: true }
);
jest.mock("@keplr-wallet/router-extension", () => ({
  InExtensionMessageRequester: class {
    async sendMessage() {
      return { enabled: false };
    }
  },
}));
jest.mock("./utils/handle-cosmos-sign", () => {
  const actual = jest.requireActual("./utils/handle-cosmos-sign");
  return {
    ...actual,
    handleCosmosPreSign: (...args: any[]) =>
      args[0]?.data.keyType === "keystone"
        ? actual.handleCosmosPreSign(...args)
        : mockPreSign(),
  };
});
let mockKeystoneScan: (response: KeystoneUR) => Promise<void>;
let mockKeystoneRequest: KeystoneUR;
jest.mock("../../pages/keystone/scan", () => ({
  ScanType: { SignCosmos: "signCosmos" },
  Scan: ({ type, onChange }: any) => {
    mockKeystoneScan = onChange;
    return <div>{type}</div>;
  },
}));
jest.mock("@keystonehq/animated-qr", () => ({
  AnimatedQRCode: ({ type, cbor }: KeystoneUR) => {
    mockKeystoneRequest = { type, cbor };
    return <div>{type}</div>;
  },
}));
jest.mock("./utils/cosmos-ledger-sign", () => ({}));
jest.mock("./utils/handle-eth-sign", () => ({
  handleEthereumPreSignByLedger: () => mockPreSign(),
}));
jest.mock(
  "@components-v2/buttons/button",
  () => ({
    ButtonV2: ({ text, onClick, disabled }: any) => (
      <button disabled={disabled} onClick={onClick}>
        {text}
      </button>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components-v2/dropdown",
  () => ({
    Dropdown: ({ children, closeClicked }: any) => (
      <section>
        <button onClick={closeClicked}>Dismiss</button>
        {children}
      </section>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components-v2/tabs/tabsPanel-2",
  () => ({
    TabsPanel: ({ tabs }: any) => (
      <div>
        {tabs.map((tab: any) => (
          <div key={tab.id}>{tab.component}</div>
        ))}
      </div>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@components-v2/form",
  () => ({ MemoInput: ({ memoConfig }: any) => <div>{memoConfig.memo}</div> }),
  { virtual: true }
);
jest.mock(
  "@components-v2/form/fee-buttons-v2",
  () => ({ FeeButtons: () => null }),
  { virtual: true }
);
let mockSetEffectiveSignDoc: (wrapper: unknown) => void;
// Financial-config boundary is deterministic. Actual pages, child renderers,
// request guards, interaction stores, Router and producer completion run below.
jest.mock("@keplr-wallet/hooks", () => ({
  useZeroAllowedGasConfig: (_store: any, id: string) => {
    mockHookChains.push(id);
    return React.useMemo(() => ({ setGas: () => {} }), [id]);
  },
  useSignDocAmountConfig: (_store: any, _account: any, id: string) =>
    React.useMemo(
      () => ({ setSignDocHelper: () => {}, setDisableBalanceCheck: () => {} }),
      [id]
    ),
  useFeeConfig: (_store: any, _queries: any, id: string) =>
    React.useMemo(
      () => ({
        setManualFee: () => {},
        setFeeType: () => {},
        setDisableBalanceCheck: () => {},
        error: feeBoundary.error,
        fee: feeBoundary.fee,
        sender: feeBoundary.sender,
        isManual: false,
      }),
      [id]
    ),
  // Real error classes for the visible approve-block-reason mapping.
  NotLoadedFeeError: jest.requireActual("../../../../hooks/src/tx/errors")
    .NotLoadedFeeError,
  InsufficientFeeError: jest.requireActual("../../../../hooks/src/tx/errors")
    .InsufficientFeeError,
  useMemoConfig: (_store: any, id: string) =>
    React.useMemo(
      () =>
        observable({
          memo: "",
          error: undefined,
          setMemo(value: string) {
            this.memo = value;
          },
        }),
      [id]
    ),
  useSignDocHelper: () => {
    const helper = React.useMemo(
      () =>
        observable({
          signDocWrapper: undefined as any,
          get signDocJson() {
            return this.signDocWrapper?.aminoSignDoc;
          },
          setSignDocWrapper(wrapper: any) {
            this.signDocWrapper = wrapper;
          },
        }),
      []
    );
    mockSetEffectiveSignDoc = (wrapper) => helper.setSignDocWrapper(wrapper);
    return helper;
  },
}));
import { SignPageV2 } from "./index";
import { InsufficientFeeError, NotLoadedFeeError } from "@keplr-wallet/hooks";
import * as fs from "fs";
import * as path from "path";
import { KeystoneUR } from "../../utils/keystone";
import { Hash, PrivKeySecp256k1 } from "@keplr-wallet/crypto";
// eslint-disable-next-line import/no-extraneous-dependencies
import {
  CosmosSignRequest,
  CosmosSignature,
} from "@keystonehq/bc-ur-registry-cosmos";
import { SignEthereumPage } from "./eth-sign";
import { WasmExecutionMsgView } from "./messages";
import { InteractionStore } from "../../../../stores-core/src/core/interaction/interaction";
import { SignInteractionStore } from "../../../../stores-core/src/core/interaction/sign";
import { SignEthereumInteractionStore } from "../../../../stores-core/src/core/interaction/eth-sign";
import { InteractionService } from "../../../../background/src/interaction/service";
import { init } from "../../../../background/src/interaction/init";
import { ExtensionGuards } from "../../../../router-extension/src/guard/extension";
import { Router, JSONUint8Array } from "@keplr-wallet/router";
import { EthSignType } from "@keplr-wallet/types";
const { makeADR36AminoSignDoc, Bech32Address, SignDocWrapper } =
  jest.requireActual("@keplr-wallet/cosmos");
class TestRouter extends Router {
  protected attachHandler() {}
  protected detachHandler() {}
  async send(msg: any) {
    return JSONUint8Array.unwrap(
      await this.handleMessage(
        {
          type: msg.type(),
          msg: JSONUint8Array.wrap({
            ...msg,
            origin: "https://public.example",
          }),
        },
        { id: "public", url: "https://public.example" }
      )
    );
  }
}
const signer = new Bech32Address(Buffer.alloc(20, 1)).toBech32("test");
const currency = {
  coinDenom: "REQ",
  coinMinimalDenom: "ureq",
  coinDecimals: 6,
};
const chains = [
  "cosmos-1",
  "request-1",
  "other-1",
  "eip155:1",
  "cardano-preview",
].map((chainId) => ({
  chainId,
  chainName: chainId,
  bip44: { coinType: 118 },
  currencies: [currency],
  feeCurrencies: [currency],
  stakeCurrency: currency,
  features: chainId.startsWith("cardano") ? ["cardano"] : [],
  hasFeature: () => false,
}));
const doc = (chain_id = "request-1") => ({
  chain_id,
  account_number: "0",
  sequence: "0",
  fee: { gas: "0", amount: [] },
  msgs: [],
  memo: "requested memo",
});
async function fixture(eth = false, adr = false) {
  const router = new TestRouter((sender) => ({
    sender,
    isInternalMsg: true,
    requestInteraction: async () => {
      throw Error("unexpected UI route");
    },
  }));
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  const service = new InteractionService(
    { sendMessage: async () => undefined } as any,
    { getIsEnabled: () => false } as any
  );
  init(router, service);
  await router.listen("background");
  const captures: any[] = [];
  // One approval/rejection spy pair per enqueued request: the first pair is
  // exposed as `approved`/`rejected`, later pairs as `approvals[i]`/
  // `rejections[i]`, so a replacement request can be told apart from the one
  // the window rendered.
  const approvals: jest.Mock[] = [];
  const rejections: jest.Mock[] = [];
  const enqueue = async (type: string, data: any) => {
    const approve = jest.fn();
    const reject = jest.fn();
    approvals.push(approve);
    rejections.push(reject);
    void service
      .waitApproveV2(
        {
          isInternalMsg: true,
          sender: { tab: { id: 1, windowId: 1 } },
          requestInteraction: async (_uri: string, msg: any) => {
            captures.push(msg.data);
          },
        } as any,
        "/sign",
        type,
        data,
        (res: any) => {
          approve(res);
          return res;
        }
      )
      .catch((error) => reject(error));
    for (let i = 0; i < 30 && !captures.length; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    return captures.shift();
  };
  const payload: any = {
    chainId: eth ? "eip155:1" : "request-1",
    mode: "amino",
    origin: "https://public.example",
    signer,
    pubKey: new Uint8Array(),
    keyType: "mnemonic",
    keyId: "wallet-a",
    keyInsensitive: {},
    signOptions: { preferNoSetFee: true, preferNoSetMemo: true },
    signDoc: adr ? makeADR36AminoSignDoc(signer, "public ADR36") : doc(),
    message: new Uint8Array(Buffer.from("plain Ethereum message")),
    signType: EthSignType.MESSAGE,
  };
  const waiting = await enqueue(
    eth ? "request-sign-ethereum" : "request-sign-cosmos",
    payload
  );
  const calls: any[] = [];
  const requester = {
    sendMessage: async (_port: string, msg: any) => {
      calls.push(msg);
      return router.send(msg);
    },
  };
  const interaction = new InteractionStore(
    new TestRouter((sender) => ({ sender, isInternalMsg: true } as any)),
    requester as any
  );
  await interaction.init();
  const accounts: string[] = [];
  const account = {
    broadcastInProgress: false,
    isNanoLedger: false,
    cosmos: { msgOpts: {} },
    cosmwasm: { msgOpts: {} },
    secret: { msgOpts: {} },
  };
  mockStore = {
    chainStore: observable(
      {
        current: chains[0],
        chainInfos: chains,
        selectedChainId: "cosmos-1",
        selectChain: jest.fn(),
        getChain: (id: string) => chains.find((chain) => chain.chainId === id),
      },
      { selectChain: false }
    ),
    keyRingStore: observable({
      selectedKeyInfo: { id: "wallet-a", type: "mnemonic" },
      status: "unlocked",
    }),
    signInteractionStore: new SignInteractionStore(interaction),
    signEthereumInteractionStore: new SignEthereumInteractionStore(interaction),
    accountStore: {
      getAccount: (id: string) => {
        accounts.push(id);
        return account;
      },
    },
    queriesStore: {},
    priceStore: { calculatePrice: () => undefined },
    ledgerInitStore: { isWebHID: false },
  };
  return {
    interaction,
    service,
    approved: approvals[0],
    rejected: rejections[0],
    approvals,
    rejections,
    enqueue,
    waiting,
    payload,
    accounts,
    calls,
  };
}
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  mockPreSign = async () => undefined;
  mockHookChains.length = 0;
  feeBoundary = {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render(page = <SignPageV2 />) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <IntlProvider locale="en" onError={() => {}}>
          {page}
        </IntlProvider>
      </MemoryRouter>
    )
  );
}
function button(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === text
  );
  if (!button) throw Error("missing button " + text + ": " + host.textContent);
  return button;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
}
it("mounted Cosmos uses requested account/hooks/memo through A→C without mount Select and approves via actual store/router", async () => {
  const f = await fixture();
  await render();
  expect(host.textContent).toContain("requested memo");
  expect(f.accounts.every((id) => id === "request-1")).toBe(true);
  expect(mockHookChains.every((id) => id === "request-1")).toBe(true);
  await act(async () =>
    runInAction(() => {
      mockStore.chainStore.current = chains[2];
      mockStore.chainStore.selectedChainId = "other-1";
    })
  );
  expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
  await click("Approve transaction");
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.approved.mock.calls[0][0].newSignDoc.chain_id).toBe("request-1");
});
it("mounted lawful Cosmos ADR36 and real EVM page approve requested context", async () => {
  const f = await fixture(false, true);
  await render();
  expect(host.textContent).toContain("request-1");
  expect(host.textContent).toContain("public ADR36");
  await click("Approve transaction");
  expect(f.approved).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  root = createRoot(host);
  const g = await fixture(true);
  await render(<SignEthereumPage />);
  expect(host.textContent).toContain("eip155:1");
  expect(host.textContent).toContain("plain Ethereum message");
  expect(g.accounts.every((id) => id === "eip155:1")).toBe(true);
  await click("Approve transaction");
  expect(g.approved).toHaveBeenCalledTimes(1);
});
it.each(["wallet", "lock", "replacement"])(
  "held hardware result cannot approve after %s drift",
  async (mode) => {
    const f = await fixture();
    let release!: (value: undefined) => void;
    mockPreSign = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    await render();
    await act(async () => {
      button("Approve transaction").click();
    });
    await act(async () =>
      runInAction(() => {
        if (mode === "wallet")
          mockStore.keyRingStore.selectedKeyInfo = {
            id: "wallet-b",
            type: "mnemonic",
          };
        if (mode === "lock") mockStore.keyRingStore.status = "locked";
        if (mode === "replacement")
          f.interaction.data = [{ ...f.waiting, id: "successor" }];
      })
    );
    await act(async () => {
      release(undefined);
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(f.approved).not.toHaveBeenCalled();
    expect(f.rejected).not.toHaveBeenCalled();
  }
);
it("replacement unmount cannot reject successor; malformed/unknown/generic Cardano fail closed", async () => {
  const f = await fixture();
  await render();
  await act(async () =>
    runInAction(() => {
      f.interaction.data = [
        {
          ...f.waiting,
          id: "successor",
          data: { ...f.payload, chainId: "unknown" },
        },
      ];
    })
  );
  expect(host.textContent).toContain("unknown_chain");
  expect(f.rejected).not.toHaveBeenCalled();
  await act(async () =>
    runInAction(() => {
      f.interaction.data = [
        {
          ...f.waiting,
          id: "cardano",
          data: {
            ...f.payload,
            chainId: "cardano-preview",
            signDoc: doc("cardano-preview"),
          },
        },
      ];
    })
  );
  expect(host.textContent).toContain("unsupported_signing_capability");
  expect(f.approved).not.toHaveBeenCalled();
});
it("actual Wasm view requests B enigma and discards late decrypt after owner revoke", async () => {
  await fixture();
  let valid = true;
  let release!: (value: Uint8Array) => void;
  const decrypt = jest.fn(
    () =>
      new Promise<Uint8Array>((resolve) => {
        release = resolve;
      })
  );
  const getEnigmaUtils = jest.fn(() => ({ decrypt }));
  const getAccount = jest.fn(() => ({
    getKeplr: async () => ({ getEnigmaUtils }),
  }));
  mockStore.accountStore = { getAccount };
  const context = {
    chainId: "request-1",
    validate: () => {
      if (!valid) throw Error("owner_changed");
    },
  };
  await render(
    <WasmExecutionMsgView
      msg={Buffer.alloc(96).toString("base64")}
      requestedContext={context}
    />
  );
  expect(getAccount).toHaveBeenCalledWith("request-1");
  expect(getEnigmaUtils).toHaveBeenCalledWith("request-1");
  valid = false;
  await act(async () => {
    release(
      new Uint8Array(
        Buffer.concat([Buffer.alloc(64), Buffer.from('{"private":"late"}')])
      )
    );
  });
  expect(host.textContent).not.toContain("late");
});

it("same-ID payload chain change never recaptures displayed request or approves", async () => {
  const f = await fixture();
  await render();
  await act(async () =>
    runInAction(() => {
      f.interaction.data = [
        {
          ...f.waiting,
          data: { ...f.payload, chainId: "other-1", signDoc: doc("other-1") },
        },
      ];
    })
  );
  expect(host.textContent).not.toContain("Approve transaction");
  expect(f.approved).not.toHaveBeenCalled();
  expect(f.rejected).not.toHaveBeenCalled();
});
it("lock then unlock keeps the original request revoked", async () => {
  const f = await fixture();
  await render();
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "locked";
    })
  );
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    })
  );
  expect(host.textContent).toContain("wallet_changed");
  expect(f.approved).not.toHaveBeenCalled();
});
it("delayed keyring hydration renders loading, never terminal wallet_changed, and self-heals to the confirmed owner", async () => {
  const f = await fixture();
  runInAction(() => {
    mockStore.keyRingStore.status = "not-loaded";
  });
  await render();
  expect(
    host.querySelector('[data-testid="sign-request-loading"]')
  ).not.toBeNull();
  expect(host.textContent).not.toContain("wallet_changed");
  expect(host.textContent).not.toContain("Approve transaction");
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    })
  );
  expect(host.textContent).toContain("requested memo");
  await click("Approve transaction");
  expect(f.approved).toHaveBeenCalledTimes(1);
});
it("a wallet selected only after hydration never binds the request; Reject settles it", async () => {
  const f = await fixture();
  runInAction(() => {
    mockStore.keyRingStore.status = "not-loaded";
    mockStore.keyRingStore.selectedKeyInfo = {
      id: "wallet-b",
      type: "mnemonic",
    };
  });
  await render();
  expect(
    host.querySelector('[data-testid="sign-request-loading"]')
  ).not.toBeNull();
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    })
  );
  expect(host.textContent).toContain("wallet_changed");
  expect(host.textContent).not.toContain("Approve transaction");
  await click("Reject request");
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(f.rejected.mock.calls[0][0].message).toBe("Request rejected");
  expect(f.approved).not.toHaveBeenCalled();
});
it("Reject from the wallet_changed state completes the original request without a signature", async () => {
  const f = await fixture();
  await render();
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "locked";
    })
  );
  expect(host.textContent).toContain("wallet_changed");
  await click("Reject request");
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(f.rejected.mock.calls[0][0].message).toBe("Request rejected");
  expect(f.approved).not.toHaveBeenCalled();
});
it("a stale Reject handler skips the replacement request; the re-rendered successor rejects normally", async () => {
  const f = await fixture();
  const successor = await f.enqueue("request-sign-cosmos", { ...f.payload });
  await render();
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "locked";
    })
  );
  expect(host.textContent).toContain("wallet_changed");
  // The live store already holds the successor while this committed render —
  // and the Reject handler it installed — still belongs to the original
  // request. The stale handler must leave the successor untouched.
  runInAction(() => {
    f.interaction.data = [successor];
  });
  await act(async () => {
    button("Reject request").click();
  });
  expect(f.rejections[0]).not.toHaveBeenCalled();
  expect(f.rejections[1]).not.toHaveBeenCalled();
  expect(f.approvals[0]).not.toHaveBeenCalled();
  expect(f.approvals[1]).not.toHaveBeenCalled();
  // Once the window renders the successor, rejecting it is the ordinary path.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await click("Reject request");
  expect(f.rejections[1]).toHaveBeenCalledTimes(1);
  expect(f.rejections[1].mock.calls[0][0].message).toBe("Request rejected");
  expect(f.rejections[0]).not.toHaveBeenCalled();
  expect(f.approvals[0]).not.toHaveBeenCalled();
  expect(f.approvals[1]).not.toHaveBeenCalled();
});
it("lock/unlock before the first ready projection stays revoked; Reject settles the request without a signature", async () => {
  const f = await fixture();
  runInAction(() => {
    mockStore.keyRingStore.status = "not-loaded";
  });
  await render();
  expect(
    host.querySelector('[data-testid="sign-request-loading"]')
  ).not.toBeNull();
  // The session transitions before the popup ever projects a ready owner.
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "locked";
    })
  );
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    })
  );
  expect(host.textContent).toContain("wallet_changed");
  expect(host.textContent).not.toContain("Approve transaction");
  await click("Reject request");
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(f.rejected.mock.calls[0][0].message).toBe("Request rejected");
  expect(f.approved).not.toHaveBeenCalled();
});
it("a wallet switch back before the first ready projection stays pending; the hydrated window still rejects the request", async () => {
  const f = await fixture();
  runInAction(() => {
    mockStore.keyRingStore.status = "not-loaded";
  });
  await render();
  expect(
    host.querySelector('[data-testid="sign-request-loading"]')
  ).not.toBeNull();
  // Owner churn that ends on the confirmed wallet, before hydration: for this
  // window it is hydration, not an owner change.
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.selectedKeyInfo = {
        id: "wallet-b",
        type: "mnemonic",
      };
    })
  );
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.selectedKeyInfo = {
        id: "wallet-a",
        type: "mnemonic",
      };
    })
  );
  expect(
    host.querySelector('[data-testid="sign-request-loading"]')
  ).not.toBeNull();
  await act(async () =>
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    })
  );
  // The popup cannot observe that churn: the owner projection matches the
  // payload again. The background authority fence is what refuses to sign such
  // a request (keyring-cosmos/sign-request-authority.spec.ts); the window
  // itself stays usable and the request stays rejectable.
  expect(host.textContent).toContain("requested memo");
  await click("Dismiss");
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(f.rejected.mock.calls[0][0].message).toBe("Request rejected");
  expect(f.approved).not.toHaveBeenCalled();
});
it("malformed SignDoc renders dismissible shell without throwing through React", async () => {
  const f = await fixture();
  await act(async () =>
    runInAction(() => {
      f.interaction.data = [
        { ...f.waiting, data: { ...f.payload, signDoc: {} } },
      ];
    })
  );
  await render();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await click("Reject request");
  expect(f.rejected).toHaveBeenCalledTimes(1);
});
it("actual Wasm view publishes current requested-chain plaintext", async () => {
  await fixture();
  const plain = new Uint8Array(
    Buffer.concat([Buffer.alloc(64), Buffer.from('{"public":"current"}')])
  );
  const getEnigmaUtils = jest.fn(() => ({ decrypt: async () => plain }));
  mockStore.accountStore = {
    getAccount: jest.fn(() => ({ getKeplr: async () => ({ getEnigmaUtils }) })),
  };
  await render(
    <WasmExecutionMsgView
      msg={Buffer.alloc(96).toString("base64")}
      requestedContext={{ chainId: "request-1", validate: () => {} }}
    />
  );
  expect(host.textContent).toContain("current");
  expect(getEnigmaUtils).toHaveBeenCalledWith("request-1");
});

it("batched lock/unlock during held hardware remains revoked despite final unlocked projection", async () => {
  const f = await fixture();
  let release!: (value: undefined) => void;
  mockPreSign = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  await render();
  await act(async () => {
    button("Approve transaction").click();
  });
  await act(async () => {
    runInAction(() => {
      mockStore.keyRingStore.status = "locked";
    });
    runInAction(() => {
      mockStore.keyRingStore.status = "unlocked";
    });
    release(undefined);
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(f.approved).not.toHaveBeenCalled();
  expect(host.textContent).toContain("wallet_changed");
});
it("EVM hardware completion is dropped after selected wallet drift", async () => {
  const f = await fixture(true);
  runInAction(() => {
    f.interaction.data = [
      { ...f.waiting, data: { ...f.payload, keyType: "ledger" } },
    ];
  });
  let release!: (value: undefined) => void;
  mockPreSign = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  await render(<SignEthereumPage />);
  await act(async () => {
    button("Approve transaction").click();
  });
  await act(async () => {
    runInAction(() => {
      mockStore.keyRingStore.selectedKeyInfo = {
        id: "wallet-b",
        type: "mnemonic",
      };
    });
    release(undefined);
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(f.approved).not.toHaveBeenCalled();
});

it("actual SignPage details/amino fanout decrypts only the requested full chain", async () => {
  const f = await fixture();
  const msg = {
    type: "secret/MsgExecuteContract",
    value: {
      sender: signer,
      contract: signer,
      callback_code_hash: "public-hash",
      msg: Buffer.alloc(96).toString("base64"),
      sent_funds: [],
    },
  };
  runInAction(() => {
    f.interaction.data = [
      {
        ...f.waiting,
        data: { ...f.payload, signDoc: { ...doc(), msgs: [msg] } },
      },
    ];
  });
  const plain = new Uint8Array(
    Buffer.concat([Buffer.alloc(64), Buffer.from('{"nested":"requested"}')])
  );
  const getEnigmaUtils = jest.fn(() => ({ decrypt: async () => plain }));
  const opts = {
    send: { native: { type: "send" } },
    ibcTransfer: { type: "ibc" },
    redelegate: { type: "redelegate" },
    undelegate: { type: "undelegate" },
    delegate: { type: "delegate" },
    withdrawRewards: { type: "withdraw" },
    govVote: { type: "vote" },
    govSubmitProposal: { type: "proposal" },
  };
  mockStore.accountStore = {
    getAccount: jest.fn(() => ({
      broadcastInProgress: false,
      isNanoLedger: false,
      cosmos: { msgOpts: opts },
      cosmwasm: { msgOpts: { executeWasm: { type: "wasm" } } },
      secret: { msgOpts: { executeSecretWasm: { type: msg.type } } },
      getKeplr: async () => ({ getEnigmaUtils }),
    })),
  };
  await render();
  expect(host.textContent).toContain('"nested": "requested"');
  expect(getEnigmaUtils).toHaveBeenCalledWith("request-1");
  expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
});

it("actual SignPage details/direct fanout renders requested contract and approves real direct bytes", async () => {
  const f = await fixture();
  const { SignDoc, TxBody, AuthInfo } = jest.requireActual(
    "@keplr-wallet/proto-types/cosmos/tx/v1beta1/tx"
  );
  const { MsgExecuteContract } = jest.requireActual(
    "@keplr-wallet/proto-types/cosmwasm/wasm/v1/tx"
  );
  const bytes = SignDoc.encode(
    SignDoc.fromPartial({
      chainId: "request-1",
      bodyBytes: TxBody.encode(
        TxBody.fromPartial({
          memo: "direct requested memo",
          messages: [
            {
              typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
              value: MsgExecuteContract.encode(
                MsgExecuteContract.fromPartial({
                  sender: signer,
                  contract: signer,
                  msg: Buffer.from('{"direct":"requested"}'),
                })
              ).finish(),
            },
          ],
        })
      ).finish(),
      authInfoBytes: AuthInfo.encode(
        AuthInfo.fromPartial({ fee: { amount: [] } })
      ).finish(),
    })
  ).finish();
  runInAction(() => {
    f.interaction.data = [
      {
        ...f.waiting,
        data: { ...f.payload, mode: "direct", signDocBytes: bytes },
      },
    ];
  });
  await render();
  expect(host.textContent).toContain('"direct": "requested"');
  expect(host.textContent).toContain("direct requested memo");
  await click("Approve transaction");
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.approved.mock.calls[0][0].newSignDocBytes).toBeInstanceOf(
    Uint8Array
  );
  expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
});

async function keystoneFixture() {
  const f = await fixture();
  const key = new PrivKeySecp256k1(Buffer.alloc(32, 9));
  const publicKey = Buffer.from(key.getPubKey().toBytes());
  const signer = new Bech32Address(key.getPubKey().getCosmosAddress()).toBech32(
    "test"
  );
  const payload = {
    ...f.payload,
    keyType: "keystone",
    pubKey: publicKey,
    signer,
    keyInsensitive: {
      xfp: "abcd1234",
      keys: { "m/44'/118'/0'/0/0": { pubKey: publicKey.toString("hex") } },
    },
  };
  runInAction(() => {
    mockStore.keyRingStore.selectedKeyInfo.type = "keystone";
    f.interaction.data = [{ ...f.waiting, data: payload }];
  });
  return {
    ...f,
    payload,
    signature(request: KeystoneUR) {
      const decoded = CosmosSignRequest.fromCBOR(
        Buffer.from(request.cbor, "hex")
      );
      const { r, s } = key.signDigest32(Hash.sha256(decoded.getSignData()));
      const response = new CosmosSignature(
        Buffer.concat([r, s]),
        decoded.getRequestId(),
        publicKey
      ).toUR();
      return { type: response.type, cbor: response.cbor.toString("hex") };
    },
  };
}

it("Cosmos Keystone real UR reaches the current approval once after cancel and retry", async () => {
  const f = await keystoneFixture();
  await render();
  await click("Approve transaction");
  expect(mockKeystoneRequest.type).toBe("cosmos-sign-request");
  await click("Scan signature");
  expect(host.textContent).toContain("signCosmos");
  const oldScan = mockKeystoneScan;
  const firstRequest = mockKeystoneRequest;
  await click("Cancel Keystone signing");

  await click("Approve transaction");
  expect(mockKeystoneRequest.cbor).not.toEqual(firstRequest.cbor);
  await click("Scan signature");
  const currentScan = mockKeystoneScan;
  const response = f.signature(mockKeystoneRequest);
  await act(async () => {
    await oldScan(f.signature(firstRequest));
    expect(f.approved).not.toHaveBeenCalled();
    await currentScan(response);
    await currentScan(response);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.approved.mock.calls[0][0]).toMatchObject({
    newSignDoc: f.payload.signDoc,
    signature: expect.any(Uint8Array),
  });
});

it.each([
  "owner",
  "replacement",
  "same-ID payload",
  "effective memo",
  "unmount",
  "store delay",
])("Cosmos Keystone cannot approve after %s changes", async (change) => {
  const f = await keystoneFixture();
  await render();
  await click("Approve transaction");
  await click("Scan signature");
  const scan = mockKeystoneScan;
  const response = f.signature(mockKeystoneRequest);
  if (change === "store delay") {
    await act(async () => await scan(response));
  }
  if (change === "unmount") {
    await render(<div />);
  } else {
    await act(async () =>
      runInAction(() => {
        if (change === "owner") {
          mockStore.keyRingStore.selectedKeyInfo.id = "wallet-b";
        } else if (change === "effective memo") {
          mockSetEffectiveSignDoc(
            SignDocWrapper.fromAminoSignDoc({
              ...f.payload.signDoc,
              memo: "new effective memo",
            })
          );
        } else {
          f.interaction.data = [
            {
              ...f.waiting,
              id: change === "replacement" ? "successor" : f.waiting.id,
              data: {
                ...f.payload,
                signDoc: { ...f.payload.signDoc, memo: "different approval" },
              },
            },
          ];
        }
      })
    );
  }
  await act(async () => {
    await scan(response);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(f.approved).not.toHaveBeenCalled();
  if (change === "unmount") {
    // Closing the approval view still performs its existing request rejection.
    expect(f.rejected).toHaveBeenCalledTimes(1);
  } else {
    expect(f.rejected).not.toHaveBeenCalled();
  }
});

it("the Cosmos Keystone production route refuses Ethermint before creating a QR request", async () => {
  const f = await keystoneFixture();
  const getChain = mockStore.chainStore.getChain;
  runInAction(() => {
    mockStore.chainStore.getChain = (id: string) => ({
      ...getChain(id),
      hasFeature: (feature: string) => feature === "eth-key-sign",
    });
  });
  await render();
  await click("Approve transaction");
  expect(host.textContent).toContain(
    "Keystone QR signing is unavailable for Ethermint"
  );
  expect(host.textContent).not.toContain("cosmos-sign-request");
  expect(f.approved).not.toHaveBeenCalled();
});

// Approval shows distinct messages while checking fees, after a failed balance
// query, and when the balance is insufficient.
const enMessages: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../languages/en.json"), "utf8")
);
const koMessages: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../languages/ko.json"), "utf8")
);
async function renderBlockCase(opts: {
  feeError: Error;
  balanceError?: Error;
}) {
  feeBoundary = {
    error: opts.feeError,
    fee: {
      amount: [{ denom: currency.coinMinimalDenom, amount: "5000" }],
      currency,
    },
    sender: signer,
  };
  const f = await fixture();
  mockStore.queriesStore = {
    get: () => ({
      queryBalances: {
        getQueryBech32Address: () => ({
          balances: [
            {
              currency: { coinMinimalDenom: currency.coinMinimalDenom },
              error: opts.balanceError,
            },
          ],
        }),
      },
    }),
  };
  await act(async () =>
    root.render(
      <MemoryRouter>
        <IntlProvider locale="en" messages={enMessages} onError={() => {}}>
          <SignPageV2 />
        </IntlProvider>
      </MemoryRouter>
    )
  );
  return f;
}
it("block reason: NotLoadedFeeError renders the neutral fee-checking banner and keeps Approve disabled", async () => {
  expect(enMessages["sign.approve.blocked.checking-fee"]).toBe(
    "Checking the fee…"
  );
  expect(enMessages["sign.approve.blocked.checking-balance"]).toBeUndefined();
  expect(koMessages["sign.approve.blocked.checking-fee"]).toBe(
    "수수료를 확인하는 중…"
  );
  const f = await renderBlockCase({
    feeError: new NotLoadedFeeError("fee data not loaded"),
  });
  const banner = host.querySelector("[data-testid=approve-block-reason]");
  expect(banner).not.toBeNull();
  expect(banner?.textContent).toBe("Checking the fee…");
  expect(banner?.getAttribute("role")).toBe("status");
  expect(host.textContent).not.toContain("Checking the account balance");
  expect(button("Approve transaction").disabled).toBe(true);
  expect(f.approved).not.toHaveBeenCalled();
});
it("block reason: InsufficientFeeError with a failed balance query renders the balance-query banner", async () => {
  await renderBlockCase({
    feeError: new InsufficientFeeError("insufficient"),
    balanceError: new Error("balance query failed"),
  });
  const banner = host.querySelector("[data-testid=approve-block-reason]");
  expect(banner?.textContent).toBe(
    enMessages["sign.approve.blocked.balance-query-failed"]
  );
  expect(banner?.textContent).toContain("Unable to check the account balance");
  expect(banner?.textContent).not.toBe(
    enMessages["sign.approve.blocked.checking-fee"]
  );
  expect(button("Approve transaction").disabled).toBe(true);
});
it("block reason: a true shortfall keeps the separate insufficient-balance banner", async () => {
  await renderBlockCase({
    feeError: new InsufficientFeeError("insufficient"),
  });
  const banner = host.querySelector("[data-testid=approve-block-reason]");
  expect(banner?.textContent).toBe(enMessages["input.fee.error.insufficient"]);
  expect(banner?.textContent).toBe(
    "Insufficient available balance for transaction fee"
  );
  expect(button("Approve transaction").disabled).toBe(true);
});
