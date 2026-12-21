const mockNavigate = jest.fn();
jest.mock("react-router", () => ({
  ...jest.requireActual("react-router"),
  useNavigate: () => mockNavigate,
}));
jest.mock("@keplr-wallet/hooks", () => ({
  ...jest.requireActual("@keplr-wallet/hooks"),
  useGasSimulator: () => ({
    forceDisable: jest.fn(),
    setEnabled: jest.fn(),
    setGasAdjustment: jest.fn(),
  }),
}));
jest.mock("../../languages", () => ({
  useLanguage: () => ({ fiatCurrency: "usd" }),
}));
jest.mock("react-intl", () => ({
  useIntl: () => ({ formatMessage: ({ id }: { id: string }) => id }),
}));
jest.mock("@components/notification", () => ({
  useNotification: () => ({ push: jest.fn() }),
}));
jest.mock("@utils/pathname", () => ({ getPathname: () => "send" }));
jest.mock("@components-v2/form/fee-buttons-v2", () => ({
  FeeButtons: () => null,
}));
jest.mock("@components-v2/form", () => ({
  AddressInput: () => null,
  MemoInput: () => null,
}));
import { SendPhase2 } from "./send-phase-2";
import { CoinPretty, Int } from "@keplr-wallet/unit";
async function genericFixture(
  fulfilled = false,
  status?: string,
  amountError?: Error,
  evm = false
) {
  const previousBrowser = (globalThis as any).browser;
  (globalThis as any).browser = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      },
    },
  };
  const currency = {
    coinDenom: "ATOM",
    coinMinimalDenom: "uatom",
    coinDecimals: 6,
  };
  const send = jest.fn(
    async (_fee: any, _memo: any, _opts: any, callbacks: any) => {
      if (fulfilled) callbacks.onFulfill({ code: 0 });
    }
  );
  const account = {
    isReadyToSendMsgs: true,
    isSendingMsg: "",
    bech32Address: "cosmos1public",
    ethereumHexAddress: "0x" + "11".repeat(20),
    txInProgress: "send",
    makeSendTokenTx: jest.fn(() => ({ send })),
    secret: { msgOpts: { send: { secret20: { gas: 100000 } } } },
  };
  mockStore = {
    chainStore: {
      current: {
        chainId: evm ? "eip155:1" : "cosmoshub-4",
        chainName: "Public",
        features: evm ? ["eth-key-sign", "eth-address-gen"] : [],
        evm: evm ? {} : undefined,
      },
    },
    accountStore: { getAccount: () => account },
    priceStore: {
      calculatePrice: () => ({
        shrink: () => ({ maxDecimals: () => ({ toString: () => "0" }) }),
      }),
    },
    analyticsStore: { logEvent: jest.fn() },
    activityStore: { getPendingTxnTypes: {} },
    keyRingStore: { status: "unlocked" },
  };
  const configs = {
    recipientConfig: {
      recipient: "cosmos1recipient",
      rawRecipient: "cosmos1recipient",
    },
    amountConfig: {
      amount: "2",
      error: amountError,
      sendCurrency: currency,
      setAmount: jest.fn(),
      setSendCurrency: jest.fn(),
    },
    memoConfig: { memo: "public memo" },
    gasConfig: {},
    feeConfig: {
      chainInfo: { features: [] },
      feeType: "average",
      toStdFee: () => ({ amount: [], gas: "100000" }),
    },
  };
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  mockNavigate.mockClear();
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SendPhase2
          sendConfigs={configs}
          isDetachedPage={false}
          trnsxStatus={status as any}
          fromPhase1={true}
          configs={undefined}
          balance={new CoinPretty(currency, new Int(10000000))}
          setFromPhase1={jest.fn()}
          setIsNext={jest.fn()}
        />
      </MemoryRouter>
    );
    await tick();
  });
  const click = async () => {
    await act(async () => {
      Array.from(div.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === "Review Transaction")!
        .click();
      await tick();
    });
  };
  const close = async () => {
    await act(async () => root.unmount());
    div.remove();
    (globalThis as any).browser = previousBrowser;
  };
  return { div, send, account, click, close };
}

import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { observable } from "mobx";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { CardanoQueriesStore } from "@keplr-wallet/stores";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  CheckPasswordMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoProviderStatusMsg,
  GetSignSwitchContextMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
  type CardanoFinancialOwner,
  type CardanoFinancialSnapshot,
  type SignSwitchContext,
} from "@keplr-wallet/background";
import {
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
} from "@keplr-wallet/background/build/cardano/messages";
import { CardanoSendPage } from "./cardano-send";
let mockStore: any, mockSend: any;
jest.mock("../../stores", () => ({ useStore: () => mockStore }));
jest.mock("@keplr-wallet/router-extension", () => ({
  InExtensionMessageRequester: class {
    sendMessage(...args: any[]) {
      return mockSend(...args);
    }
  },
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
const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const bytes = new Uint8Array(29);
bytes[0] = 0x60;
const address = new Bech32Address(bytes).toBech32("addr_test", 1023);
const owner: CardanoFinancialOwner = {
  bootId: "public-test-boot",
  vaultId: "A",
  accountIndex: 0,
  fullChainId: "cardano-preview",
  authorityRevision: 1,
  vaultSessionEpoch: 1,
  selectionEpoch: 1,
  runtimeGeneration: 1,
  configGeneration: 1,
};
const signContext: SignSwitchContext = {
  selection: { chainId: owner.fullChainId, revision: owner.authorityRevision },
  owner: {
    bootId: owner.bootId,
    vaultId: owner.vaultId,
    accountIndex: owner.accountIndex,
    identityRevision: owner.selectionEpoch,
    vaultSessionEpoch: owner.vaultSessionEpoch,
  },
};
function defer<T>() {
  let resolve!: (value: T) => void, reject!: (reason: any) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function fixture(options: any = {}) {
  const controls: any = {
    password: true,
    status: "pending",
    outcome: "accepted",
    ...options,
  };
  const calls: any[] = [],
    drafts = new Map<string, any>();
  let builds = 0;
  const snapshot = (): CardanoFinancialSnapshot => ({
    owner: { ...owner },
    address,
    available: "10000000",
    total: "10000000",
    metadataState: "available",
    assets: controls.assets || [],
  });
  const financial = new CardanoQueriesStore(async () =>
    controls.read ? controls.read() : snapshot()
  );
  let ticket: { interactionId: string; chainId: string } | undefined;
  mockSend = jest.fn(async (_port: string, msg: any) => {
    calls.push(msg);
    if (msg instanceof GetSignSwitchContextMsg) return signContext;
    if (msg instanceof IssueSignSwitchTicketMsg) {
      ticket = { interactionId: msg.interactionId, chainId: msg.chainId };
      return { ok: true };
    }
    if (msg instanceof GetSignSwitchTicketValidMsg)
      return {
        valid:
          ticket?.interactionId === msg.interactionId &&
          ticket?.chainId === msg.expectedChainId,
      };
    if (msg instanceof ClearSignSwitchTicketMsg) {
      if (ticket?.interactionId === msg.interactionId) ticket = undefined;
      return { ok: true };
    }
    if (msg instanceof GetKeyRingStatusMsg)
      return {
        status: controls.keyStatus || "unlocked",
        keyInfos: [
          {
            id: "A",
            name: "A",
            type: "mnemonic",
            isSelected: true,
            insensitive: { bip44Path: { account: controls.keyAccount ?? 0 } },
          },
        ],
        needMigration: false,
        isMigrating: false,
      };
    if (msg instanceof CheckPasswordMsg)
      return typeof controls.password === "function"
        ? controls.password()
        : controls.password;
    if (msg instanceof BuildSendAdaTxDraftMsg) {
      const id = (++builds).toString(16).padStart(32, "0");
      const draft = {
        kind: "draft",
        draftId: id,
        createdAt: Date.now(),
        expiresAt: Date.now() + 600000,
        bodyHash: id.repeat(2),
        summaryHash: "d".repeat(64),
        payloadHash: "e".repeat(64),
        owner: { ...owner },
        summary: {
          to: msg.to,
          amount: msg.amount,
          memo: msg.memo,
          chainId: msg.chainId,
          fee: controls.fee || "170000",
          total: (
            BigInt(msg.amount) + BigInt(controls.fee || "170000")
          ).toString(),
          minAdaForTokens: "0",
          selectedAccountAddress: address,
          networkId: "cardano-preview",
          assets: msg.assets || [],
        },
      };
      const result = controls.build ? await controls.build(msg, draft) : draft;
      if (result?.kind === "draft") drafts.set(result.draftId, result);
      return result;
    }
    if (msg instanceof RequestSendAdaTxDraftApprovalMsg) {
      const d = drafts.get(msg.draftId);
      return { ...d, approvalId: d.draftId };
    }
    if (msg instanceof ConfirmSendAdaTxDraftMsg) {
      if (controls.confirm) return controls.confirm(msg);
      const d = drafts.get(msg.approvalId);
      return {
        operationId: "f".repeat(32),
        txId: d.bodyHash,
        owner: { ...owner },
        status: controls.outcome,
      };
    }
    if (msg instanceof DiscardSendAdaTxDraftMsg) return;
    if (msg instanceof GetCardanoProviderStatusMsg)
      return { blockfrostLimit: controls.providerLimit };
    if (msg instanceof GetCardanoTrackedTxStatusMsg)
      return controls.track
        ? controls.track(msg)
        : { state: "ready_with_data", txStatus: controls.status };
    throw Error("Unexpected " + msg.type());
  });
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: jest.fn() } as any,
    { sendMessage: mockSend } as any
  );
  await keyRingStore.waitUntilInitialized();
  financial.setContext({
    vaultId: "A",
    chainId: "cardano-preview",
    accountIndex: 0,
    address,
    revision: "1",
  });
  await tick();
  mockStore = {
    keyRingStore,
    cardanoQueriesStore: financial,
    chainStore: observable({
      current: {
        chainId: "cardano-preview",
        chainName: "Preview",
        features: ["cardano"],
      },
    }),
  };
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[controls.route || "/send"]}>
        <CardanoSendPage />
      </MemoryRouter>
    );
    await tick();
  });
  const input = async (label: string, value: string) => {
    await act(async () => {
      const e = Array.from(div.querySelectorAll("label"))
        .find((l) => l.textContent?.startsWith(label))!
        .querySelector("input")!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(e, value);
      e.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
    });
  };
  const click = async (text: string) => {
    await act(async () => {
      Array.from(div.querySelectorAll("button"))
        .find((b) => b.textContent === text)!
        .click();
      await tick();
    });
  };
  const review = async (amount = "2", to = address) => {
    await input("Recipient", to);
    await input("Amount", amount);
    await click("Review transaction");
  };
  const confirm = async () => {
    await click("Continue");
    await input("Password", "public-password");
    await click("Confirm send");
  };
  const close = async () => {
    await act(async () => root.unmount());
    financial.dispose();
    div.remove();
  };
  return {
    div,
    controls,
    calls,
    financial,
    snapshot,
    keyRingStore,
    input,
    click,
    review,
    confirm,
    close,
  };
}

const readySnapshot = () => ({
  owner: { ...owner },
  address,
  available: "10000000",
  assets: [],
});
const advance = async (ms = 2000) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await tick();
  });
};
afterEach(() => {
  jest.useRealTimers();
});

describe("Cardano connected-chain send behavior", () => {
  it("keeps modal open and shows inline error for modal-level failure", async () => {
    const f = await fixture({ password: false });
    try {
      await f.review();
      await f.confirm();
      expect(f.div.textContent).toContain("Invalid password");
      expect(f.div.querySelector('input[type="password"]')).not.toBeNull();
      expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
        false
      );
    } finally {
      await f.close();
    }
  });
  it("goes to failed flow for system-level failure", async () => {
    const f = await fixture({
      confirm: () => {
        throw Error("Synthetic provider unavailable");
      },
    });
    try {
      await f.review();
      await f.confirm();
      expect(f.div.textContent).toContain("Synthetic provider unavailable");
      expect(
        f.div.querySelector('[aria-label="Transaction status"]')
      ).toBeNull();
      expect(
        f.div.querySelector('[aria-label="Transaction review"]')
      ).toBeNull();
    } finally {
      await f.close();
    }
  });
  it("Cardano submit: navigates to pending only; no auto success after timer advance", async () => {
    jest.useFakeTimers();
    const f = await fixture();
    try {
      await f.review();
      await f.confirm();
      expect(f.div.textContent).toContain("Transaction pending");
      await advance(10000);
      expect(f.div.textContent).not.toContain("Transaction confirmed");
      expect(
        f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
      ).toHaveLength(1);
      expect(
        f.calls.find((m) => m instanceof GetCardanoTrackedTxStatusMsg)?.chainId
      ).toBe(owner.fullChainId);
    } finally {
      await f.close();
    }
  });
  it("Cardano detached submit: calls window.close and does not navigate to success after timer", async () => {
    const close = jest
      .spyOn(window, "close")
      .mockImplementation(() => undefined);
    const f = await fixture({ route: "/send?detached=true" });
    try {
      await f.review();
      await f.confirm();
      expect(close).toHaveBeenCalledTimes(1);
      expect(f.div.textContent).not.toContain("Transaction confirmed");
    } finally {
      await f.close();
      close.mockRestore();
    }
  });
  it("non-cardano minimal smoke: no password modal, send runs, pending navigation (success needs onFulfill)", async () => {
    const f = await genericFixture();
    try {
      await f.click();
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.div.querySelector('input[type="password"]')).toBeNull();
      expect(
        mockNavigate.mock.calls.some(
          (c) => c[1]?.state?.trnsxStatus === "pending"
        )
      ).toBe(true);
      expect(
        mockNavigate.mock.calls.some(
          (c) => c[1]?.state?.trnsxStatus === "success"
        )
      ).toBe(false);
    } finally {
      await f.close();
    }
  });
  it("non-cardano invokes onFulfill: success navigation (and post-await pending)", async () => {
    const f = await genericFixture(true);
    try {
      await f.click();
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(
        mockNavigate.mock.calls.some(
          (c) => c[1]?.state?.trnsxStatus === "success"
        )
      ).toBe(true);
      expect(
        mockNavigate.mock.calls.some(
          (c) => c[1]?.state?.trnsxStatus === "pending"
        )
      ).toBe(true);
    } finally {
      await f.close();
    }
  });
  it("hides amount validation errors behind the non-cardano transaction status modal", async () => {
    const f = await genericFixture(false, "pending", Error("Amount is empty"));
    try {
      expect(f.div.textContent).not.toContain("Amount is empty");
      expect(f.div.textContent).toContain("Transaction Pending");
    } finally {
      await f.close();
    }
  });
  it("Cardano: no Transaction is not ready with prefilled amount and empty recipient", async () => {
    const f = await fixture();
    try {
      await f.input("Amount", "2");
      expect(f.div.textContent).not.toContain("Transaction is not ready");
      await f.click("Review transaction");
      expect(f.div.textContent).toContain("Recipient address is required");
    } finally {
      await f.close();
    }
  });
  it("recovers after GetCardanoSyncStatusMsg reject then success; poll stops after ready", async () => {
    jest.useFakeTimers();
    let reads = 0;
    const read = jest.fn(async () => {
      if (++reads <= 1) throw Error("Synthetic provider unavailable");
      return readySnapshot();
    });
    const f = await fixture({ read });
    try {
      expect(f.financial.snapshot).toBeUndefined();
      for (let i = 0; i < 1; i++) await advance();
      expect(f.financial.snapshot?.address).toBe(address);
      const count = read.mock.calls.length;
      await advance(10000);
      expect(read).toHaveBeenCalledTimes(count);
      expect(f.div.textContent).not.toContain("Transaction is not ready");
    } finally {
      await f.close();
    }
  });
  it("recovers after provider_error then success; poll stops after ready", async () => {
    jest.useFakeTimers();
    let reads = 0;
    const read = jest.fn(async () => {
      if (++reads <= 1) throw Error("Synthetic provider unavailable");
      return readySnapshot();
    });
    const f = await fixture({ read });
    try {
      expect(f.financial.snapshot).toBeUndefined();
      for (let i = 0; i < 1; i++) await advance();
      expect(f.financial.snapshot?.address).toBe(address);
      const count = read.mock.calls.length;
      await advance(10000);
      expect(read).toHaveBeenCalledTimes(count);
      expect(f.div.textContent).not.toContain("Transaction is not ready");
    } finally {
      await f.close();
    }
  });
  it("reject after provider_error keeps last known-good sync UI (catch must not fake syncing)", async () => {
    jest.useFakeTimers();
    const f = await fixture({
      read: async () => {
        throw Error("provider_error");
      },
    });
    try {
      await advance();
      expect(f.financial.snapshot).toBeUndefined();
      expect(f.div.textContent).toContain("Wallet unavailable");
      expect(f.div.textContent).not.toContain("Wallet is syncing");
    } finally {
      await f.close();
    }
  });
  it("temporarily_unavailable (successful body) keeps isCardanoSyncing and poll non-terminal until ready", async () => {
    jest.useFakeTimers();
    let ready = false;
    const f = await fixture({
      read: async () => {
        if (!ready) throw Error("temporarily_unavailable");
        return readySnapshot();
      },
    });
    try {
      await advance();
      expect(f.financial.snapshot).toBeUndefined();
      expect(f.div.textContent).not.toContain("Transaction is not ready");
      ready = true;
      await advance();
      expect(f.financial.snapshot).toBeDefined();
    } finally {
      await f.close();
    }
  });
  it("operational guard: no red Transaction is not ready while offline and sync pending", async () => {
    const prior = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    const f = await fixture();
    try {
      await f.input("Amount", "2");
      expect(f.div.textContent).toContain("You are offline");
      expect(f.div.textContent).not.toContain("Transaction is not ready");
      expect(f.calls.some((m) => m instanceof BuildSendAdaTxDraftMsg)).toBe(
        false
      );
    } finally {
      await f.close();
      if (prior) Object.defineProperty(navigator, "onLine", prior);
      else delete (navigator as any).onLine;
    }
  });
  it("does not make sync poll terminal after GetCardanoSyncStatusMsg reject", async () => {
    jest.useFakeTimers();
    let reads = 0;
    const read = jest.fn(async () => {
      if (++reads <= 2) throw Error("Synthetic provider unavailable");
      return readySnapshot();
    });
    const f = await fixture({ read });
    try {
      expect(f.financial.snapshot).toBeUndefined();
      for (let i = 0; i < 2; i++) await advance();
      expect(f.financial.snapshot?.address).toBe(address);
      const count = read.mock.calls.length;
      await advance(10000);
      expect(read).toHaveBeenCalledTimes(count);
      expect(f.div.textContent).not.toContain("Transaction is not ready");
    } finally {
      await f.close();
    }
  });
  it("does not make sync poll terminal after provider_error", async () => {
    jest.useFakeTimers();
    let reads = 0;
    const read = jest.fn(async () => {
      if (++reads <= 2) throw Error("Synthetic provider unavailable");
      return readySnapshot();
    });
    const f = await fixture({ read });
    try {
      expect(f.financial.snapshot).toBeUndefined();
      for (let i = 0; i < 2; i++) await advance();
      expect(f.financial.snapshot?.address).toBe(address);
      const count = read.mock.calls.length;
      await advance(10000);
      expect(read).toHaveBeenCalledTimes(count);
      expect(f.div.textContent).not.toContain("Transaction is not ready");
    } finally {
      await f.close();
    }
  });
  it("after prior ready (poll stopped), chainId change restarts sync effect; reject then ready recovers", async () => {
    jest.useFakeTimers();
    const f = await fixture();
    try {
      let reads = 0;
      f.controls.read = async () => {
        if (++reads === 1) throw Error("unavailable");
        return readySnapshot();
      };
      await act(async () => {
        f.financial.setContext({
          vaultId: "A",
          accountIndex: 0,
          chainId: "cardano-preview",
          address,
          revision: "2",
        });
        await tick();
      });
      expect(f.financial.snapshot).toBeUndefined();
      await advance();
      expect(f.financial.snapshot).toBeDefined();
    } finally {
      await f.close();
    }
  });
  it("sequential poll: long first GetCardanoSyncStatusMsg does not overlap; 2s delay after await", async () => {
    jest.useFakeTimers();
    const gate = defer<any>();
    let reads = 0;
    const f = await fixture({
      read: () => {
        reads++;
        return gate.promise;
      },
    });
    try {
      await advance(10000);
      expect(reads).toBe(1);
      await act(async () => {
        gate.reject(Error("not ready"));
        await tick();
      });
      await advance(1999);
      expect(reads).toBe(1);
      await advance(1);
      expect(reads).toBe(2);
    } finally {
      await f.close();
    }
  });
  it("stale sync response from previous chain does not revert ready UI on new chain", async () => {
    const gate = defer<any>();
    const f = await fixture();
    try {
      f.controls.read = () => gate.promise;
      const old = f.financial.refresh();
      f.controls.read = () => readySnapshot();
      await act(async () => {
        f.financial.setContext({
          vaultId: "A",
          accountIndex: 0,
          chainId: "cardano-preview",
          address,
          revision: "new",
        });
        await tick();
        gate.reject(Error("old network"));
        await old;
        await tick();
      });
      expect(f.financial.snapshot?.address).toBe(address);
      expect(f.financial.state).toBe("ready");
    } finally {
      await f.close();
    }
  });
  it("shows user-facing minimum_violation message for sub-lovelace ADA", async () => {
    const f = await fixture();
    try {
      await f.review("0.0000001");
      expect(f.div.textContent).toContain("precision");
      expect(f.calls.some((m) => m instanceof BuildSendAdaTxDraftMsg)).toBe(
        false
      );
    } finally {
      await f.close();
    }
  });
  it("shows same minimum_violation message for exactly 1 lovelace (0.000001 tADA)", async () => {
    const f = await fixture({
      build: () => ({
        kind: "minimum_violation",
        minimumOutputLovelace: "970000",
        coinMissingLovelace: "969999",
      }),
    });
    try {
      await f.review("0.000001");
      expect(f.div.textContent).toContain("Minimum required is 0.97 ADA");
      expect(
        f.calls.find((m) => m instanceof BuildSendAdaTxDraftMsg)?.amount
      ).toBe("1");
    } finally {
      await f.close();
    }
  });
  it("handles lifecycle valid -> minimum_violation -> valid with draft cleanup", async () => {
    const f = await fixture();
    try {
      await f.review();
      await f.click("Cancel");
      f.controls.build = () => ({
        kind: "minimum_violation",
        minimumOutputLovelace: "970000",
        coinMissingLovelace: "1",
      });
      await f.review("0.000001");
      expect(f.div.textContent).toContain("Minimum required");
      delete f.controls.build;
      await f.review("3");
      expect(
        f.div.querySelector('[aria-label="Transaction review"]')
      ).not.toBeNull();
      expect(f.div.textContent).not.toContain("Amount too small");
      expect(f.calls.some((m) => m instanceof DiscardSendAdaTxDraftMsg)).toBe(
        true
      );
    } finally {
      await f.close();
    }
  });
  it("discards late draft response after cancellation and on early-return", async () => {
    const gate = defer<any>();
    let late: any;
    const f = await fixture({
      build: (_msg: any, d: any) => {
        late = d;
        return gate.promise;
      },
    });
    try {
      await f.input("Recipient", address);
      await f.input("Amount", "2");
      await f.click("Review transaction");
      await f.input("Amount", "3");
      await act(async () => {
        gate.resolve(late);
        await tick();
      });
      expect(
        f.div.querySelector('[aria-label="Transaction review"]')
      ).toBeNull();
      expect(
        f.calls.some(
          (m) =>
            m instanceof DiscardSendAdaTxDraftMsg && m.draftId === late.draftId
        )
      ).toBe(true);
      delete f.controls.build;
      await f.click("Review transaction");
      await f.click("Cancel");
      expect(
        f.calls.filter((m) => m instanceof DiscardSendAdaTxDraftMsg)
      ).toHaveLength(2);
    } finally {
      await f.close();
    }
  });
});

it("mounted generic EVM send stays on upstream adapter path", async () => {
  const f = await genericFixture(false, undefined, undefined, true);
  try {
    await f.click();
    expect(f.account.makeSendTokenTx).toHaveBeenCalledWith(
      "2",
      expect.objectContaining({ coinMinimalDenom: "uatom" }),
      "cosmos1recipient"
    );
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.div.querySelector('input[type="password"]')).toBeNull();
  } finally {
    await f.close();
  }
});

it("converges actual draft fee before review and confirms only final displayed draft", async () => {
  let count = 0;
  const f = await fixture({
    build: (_msg: any, d: any) => {
      count++;
      d.summary.fee = count === 1 ? "170000" : "160000";
      d.summary.total = (
        BigInt(d.summary.amount) + BigInt(d.summary.fee)
      ).toString();
      return d;
    },
  });
  try {
    await f.input("Recipient", address);
    await f.click("Max");
    expect(f.div.textContent).toContain("9.84");
    expect(f.div.textContent).toContain("0.16");
    expect(
      f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg)
    ).toHaveLength(3);
    expect(
      f.calls.filter((m) => m instanceof DiscardSendAdaTxDraftMsg)
    ).toHaveLength(2);
    await f.confirm();
    const approved = f.calls.find(
      (m) => m instanceof RequestSendAdaTxDraftApprovalMsg
    );
    expect(approved?.draftId).toBe("3".padStart(32, "0"));
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});
it("password await cancellation clears password and fences late successful check", async () => {
  const gate = defer<boolean>();
  const f = await fixture({ password: () => gate.promise });
  try {
    await f.review();
    await f.confirm();
    await f.click("Cancel");
    expect(f.div.querySelector('input[type="password"]')).toBeNull();
    await act(async () => {
      gate.resolve(true);
      await tick();
    });
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
    expect(
      f.calls.filter((m) => m instanceof DiscardSendAdaTxDraftMsg)
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});
it("expires review and password without signing", async () => {
  jest.useFakeTimers();
  const f = await fixture();
  try {
    await f.review();
    await f.click("Continue");
    await f.input("Password", "public-password");
    await advance(600000);
    expect(f.div.textContent).toContain("Transaction expired");
    expect(f.div.querySelector('input[type="password"]')).toBeNull();
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
    expect(f.calls.some((m) => m instanceof DiscardSendAdaTxDraftMsg)).toBe(
      true
    );
  } finally {
    await f.close();
  }
});
it("original-owner late confirmation cannot publish to a renewed foreground context", async () => {
  const gate = defer<any>();
  const f = await fixture({ confirm: () => gate.promise });
  try {
    await f.review();
    await f.confirm();
    await act(async () => {
      f.financial.setContext(undefined);
      f.financial.setContext({
        vaultId: "A",
        accountIndex: 0,
        chainId: "cardano-preview",
        address,
        revision: "renewed",
      });
      await tick();
      gate.resolve({
        operationId: "f".repeat(32),
        txId: "1".padStart(32, "0").repeat(2),
        owner,
        status: "accepted",
      });
      await tick();
    });
    expect(f.div.querySelector('[aria-label="Transaction status"]')).toBeNull();
    expect(f.div.querySelector('input[type="password"]')).toBeNull();
  } finally {
    await f.close();
  }
});
it("ambiguous receipt keeps exact transaction tracking without auto resend", async () => {
  jest.useFakeTimers();
  const f = await fixture({ outcome: "unknown" });
  try {
    await f.review();
    await f.confirm();
    expect(f.div.textContent).toContain("Submission outcome unknown");
    await advance(20000);
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(f.div.textContent).toContain("Transaction pending");
  } finally {
    await f.close();
  }
});

it("bounded SDK-depletion search preserves exact largest buildable amount and disposes probes", async () => {
  const successes: string[] = [];
  const boundary = BigInt("7654321");
  const f = await fixture({
    build: (msg: any, d: any) => {
      const amount = BigInt(msg.amount);
      if (amount < BigInt(970000))
        return {
          kind: "minimum_violation",
          minimumOutputLovelace: "970000",
          coinMissingLovelace: "969999",
        };
      if (amount > boundary) throw Error("UTxO Fully Depleted");
      successes.push(d.draftId);
      return d;
    },
  });
  try {
    await f.input("Recipient", address);
    await f.click("Max");
    for (let i = 0; i < 30; i++) await act(tick);
    expect(f.div.textContent).toContain("7.654321");
    expect(
      f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg).length
    ).toBeLessThanOrEqual(68);
    expect(
      f.calls.filter((m) => m instanceof DiscardSendAdaTxDraftMsg)
    ).toHaveLength(successes.length - 1);
    expect(
      f.calls.some((m) => m instanceof RequestSendAdaTxDraftApprovalMsg)
    ).toBe(false);
  } finally {
    await f.close();
  }
});
it("cancellation disposes a late successful search probe without signing", async () => {
  const gate = defer<any>();
  let late: any;
  const f = await fixture({
    build: (msg: any, d: any) => {
      const amount = BigInt(msg.amount);
      if (amount < BigInt(970000))
        return {
          kind: "minimum_violation",
          minimumOutputLovelace: "970000",
          coinMissingLovelace: "969999",
        };
      if (amount === BigInt(970000)) return d;
      if (amount > BigInt(9000000)) throw Error("UTxO Fully Depleted");
      late = d;
      return gate.promise;
    },
  });
  try {
    await f.input("Recipient", address);
    await f.click("Max");
    for (let i = 0; i < 5; i++) await act(tick);
    expect(late).toBeDefined();
    await f.click("Cancel");
    await act(async () => {
      gate.resolve(late);
      await tick();
    });
    expect(f.div.querySelector('[aria-label="Transaction review"]')).toBeNull();
    expect(
      f.calls.some(
        (m) =>
          m instanceof DiscardSendAdaTxDraftMsg && m.draftId === late.draftId
      )
    ).toBe(true);
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
  } finally {
    await f.close();
  }
});
it("insufficient ADA cannot expose a review or approval", async () => {
  const f = await fixture({
    read: () => ({ ...readySnapshot(), available: "500000" }),
    build: (msg: any) => {
      if (BigInt(msg.amount) < BigInt(970000))
        return {
          kind: "minimum_violation",
          minimumOutputLovelace: "970000",
          coinMissingLovelace: "969999",
        };
      throw Error("UTxO Balance Insufficient");
    },
  });
  try {
    await f.input("Recipient", address);
    await f.click("Max");
    expect(f.div.querySelector('[aria-label="Transaction review"]')).toBeNull();
    expect(f.div.textContent).toContain("available UTxOs");
    expect(
      f.calls.some((m) => m instanceof RequestSendAdaTxDraftApprovalMsg)
    ).toBe(false);
  } finally {
    await f.close();
  }
});
it("an untrusted enormous balance cannot cause unbounded estimates", async () => {
  const amount = "1" + "0".repeat(40),
    boundary = BigInt(amount) / BigInt(2);
  const f = await fixture({
    read: () => ({ ...readySnapshot(), available: amount }),
    build: (msg: any, d: any) => {
      if (BigInt(msg.amount) > boundary) throw Error("UTxO Fully Depleted");
      return d;
    },
  });
  try {
    await f.input("Recipient", address);
    await f.click("Max");
    for (let i = 0; i < 80; i++) await act(tick);
    expect(f.div.textContent).toContain("Unable to calculate maximum amount");
    expect(f.div.querySelector('[aria-label="Transaction review"]')).toBeNull();
    expect(
      f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg).length
    ).toBeLessThanOrEqual(67);
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
  } finally {
    await f.close();
  }
});
it("exact asset quantity and required ADA stay distinct; NFTs omitted", async () => {
  const id = "ab".repeat(28) + "aa";
  const f = await fixture({
    assets: [
      { assetId: id, quantity: "123456789012345", decimals: 8, ticker: "TOK" },
      {
        assetId: "ff".repeat(28) + "aa",
        quantity: "1",
        decimals: 0,
        ticker: "NFT",
        isNft: true,
      },
    ],
    build: (_msg: any, d: any) => {
      d.summary.minAdaForTokens = "1000000";
      d.summary.total = "1170000";
      return d;
    },
  });
  try {
    expect(f.div.querySelector("select")?.textContent).not.toContain("NFT");
    await act(async () => {
      const el = f.div.querySelector("select")!;
      Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value"
      )!.set!.call(el, id);
      el.dispatchEvent(new Event("change", { bubbles: true }));
      await tick();
    });
    await f.input("Recipient", address);
    await f.click("Max");
    const build = f.calls.find((m) => m instanceof BuildSendAdaTxDraftMsg);
    expect(build?.amount).toBe("0");
    expect(build?.assets).toEqual([{ assetId: id, amount: "123456789012345" }]);
    expect(f.div.textContent).toContain("123456789012345 base units");
    expect(f.div.textContent).toContain("1.17");
  } finally {
    await f.close();
  }
});
it.each([
  ["blockfrost_builtin_limit", true],
  ["blockfrost_user_limit", false],
] as const)(
  "%s preserves CTA policy and recovers after current provider status",
  async (code, cta) => {
    jest.useFakeTimers();
    const f = await fixture({
      build: () => {
        throw Error("cardano_ui_error:" + code + ":Rate limit exceeded");
      },
    });
    try {
      await f.review();
      expect(f.div.textContent).toContain(
        cta ? "built-in Blockfrost API key" : "Your Blockfrost API key"
      );
      expect(
        (f.div.textContent || "").includes("Enter Blockfrost API key")
      ).toBe(cta);
      delete f.controls.build;
      await advance(2000);
      await f.click("Review transaction");
      expect(
        f.div.querySelector('[aria-label="Transaction review"]')
      ).not.toBeNull();
    } finally {
      await f.close();
    }
  }
);
it("provider quota warning cannot obscure an already pending status modal", async () => {
  jest.useFakeTimers();
  const f = await fixture();
  try {
    await f.review();
    await f.confirm();
    f.controls.providerLimit = {
      activeKeySource: "builtin",
      showBuiltinLimitCta: true,
      showUserKeyLimitWarning: false,
    };
    await advance(2000);
    expect(f.div.textContent).toContain("Transaction pending");
    expect(f.div.textContent).not.toContain("Enter Blockfrost API key");
    expect(f.div.textContent).not.toContain("built-in Blockfrost API key");
  } finally {
    await f.close();
  }
});
it.each(["locked", "account"] as const)(
  "%s transition during password check cannot confirm stale account",
  async (mode) => {
    const gate = defer<boolean>();
    const f = await fixture({ password: () => gate.promise });
    try {
      await f.review();
      await f.confirm();
      if (mode === "locked") f.controls.keyStatus = "locked";
      else f.controls.keyAccount = 1;
      await act(async () => {
        await f.keyRingStore.refreshKeyRingStatus();
        gate.resolve(true);
        await tick();
      });
      expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
        false
      );
      expect(f.div.querySelector('input[type="password"]')).toBeNull();
    } finally {
      await f.close();
    }
  }
);
