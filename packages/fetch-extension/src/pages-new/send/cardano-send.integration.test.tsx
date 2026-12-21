import { BottomNav } from "../../layouts-v2/bottom-nav";
import { Stake } from "../stake";
import { WalletActions } from "../main/wallet-actions";
import { MorePage } from "../more";
jest.mock("@utils/moonpay-currency", () => ({
  useMoonpayCurrency: () => ({ data: [] }),
  checkAddressIsBuySellWhitelisted: () => false,
}));
jest.mock("@components/confirm", () => ({
  useConfirm: () => ({ confirm: async () => true }),
}));
jest.mock("../stake/dashboard", () => ({
  Dashboard: () => (
    <div data-testid="stake-dashboard">Stake dashboard mounted</div>
  ),
}));
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { observable, runInAction } from "mobx";
import { toBech32 } from "@cosmjs/encoding";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  CheckPasswordMsg,
  LockKeyRingMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoProviderStatusMsg,
  GetSidePanelEnabledMsg,
  GetSidePanelIsSupportedMsg,
} from "@keplr-wallet/background";
import {
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
} from "@keplr-wallet/background/build/cardano/messages";
import {
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
} from "@keplr-wallet/background/build/chains/messages";
import { SendPage } from "./index";
import { CardanoSendPage } from "./cardano-send";
let mockStore: any;
let mockSend: any;
jest.mock("@components-v2/dropdown", () => ({
  Dropdown: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
jest.mock("../../stores", () => ({ useStore: () => mockStore }));
jest.mock("@keplr-wallet/router-extension", () => ({
  InExtensionMessageRequester: class {
    sendMessage(...args: any[]) {
      return mockSend(...args);
    }
  },
}));
jest.mock(
  "@layouts-v2/header-layout",
  () => ({
    HeaderLayout: ({ children }: React.PropsWithChildren) => (
      <div>{children}</div>
    ),
  }),
  { virtual: true }
);
const tick = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
const bytes = new Uint8Array(29);
bytes[0] = 0x60;
const address = toBech32("addr_test", bytes);
const owner = {
  bootId: "ui-boot",
  selectionEpoch: 1,
  vaultSessionEpoch: 1,
  authorityRevision: 1,
  vaultId: "A",
  accountIndex: 0,
  fullChainId: "cardano-preview",
};
const draft = {
  kind: "draft",
  draftId: "a".repeat(32),
  bodyHash: "b".repeat(64),
  payloadHash: "c".repeat(64),
  summaryHash: "d".repeat(64),
  owner,
  summary: {
    to: address,
    amount: "2000000",
    fee: "170000",
    total: "2170000",
    minAdaForTokens: "0",
    selectedAccountAddress: address,
    memo: "memo",
    networkId: "0",
  },
};
async function mount(parent = false) {
  let resolvePassword: (value: boolean) => void = () => undefined;
  const calls: any[] = [];
  const listeners = new Set<(msg: unknown) => void>();
  Object.assign(globalThis, {
    browser: {
      runtime: {
        onMessage: {
          addListener: (l: (msg: unknown) => void) => listeners.add(l),
          removeListener: (l: (msg: unknown) => void) => listeners.delete(l),
        },
      },
    },
  });
  let ticket: string | undefined;
  let revision = 1;
  let authorityChainId = "cardano-preview";
  mockSend = jest.fn(async (_port: string, msg: any) => {
    calls.push(msg);
    if (msg instanceof GetSignSwitchContextMsg)
      return {
        selection: { chainId: authorityChainId, revision },
        owner: {
          bootId: "ui-boot",
          vaultId: mockStore.keyRingStore.selectedKeyInfo.id,
          accountIndex: 0,
          identityRevision: 1,
          vaultSessionEpoch: 1,
        },
      };
    if (msg instanceof SelectSelectedChainIfCurrentMsg) {
      revision++;
      authorityChainId = msg.chainId;
      runInAction(() => {
        mockStore.chainStore.current = {
          chainId: msg.chainId,
          chainName: msg.chainId,
          features: msg.chainId.startsWith("cardano") ? ["cardano"] : [],
        };
      });
      return {
        status: "selected",
        selection: { chainId: msg.chainId, revision },
        owner: msg.expectedOwner,
      };
    }
    if (msg instanceof IssueSignSwitchTicketMsg) {
      ticket = msg.interactionId;
      return { ok: true };
    }
    if (msg instanceof GetSignSwitchTicketValidMsg)
      return { valid: ticket === msg.interactionId };
    if (msg instanceof ClearSignSwitchTicketMsg) {
      if (ticket === msg.interactionId) ticket = undefined;
      return { ok: true };
    }
    if (msg instanceof GetKeyRingStatusMsg)
      return {
        status: "unlocked",
        keyInfos: [
          {
            id: "A",
            name: "A",
            type: "mnemonic",
            isSelected: true,
            insensitive: { bip44Path: { account: 0 } },
          },
        ],
        needMigration: false,
        isMigrating: false,
      };
    if (msg instanceof LockKeyRingMsg) return { status: "locked" };
    if (msg instanceof CheckPasswordMsg)
      return new Promise<boolean>((resolve) => {
        resolvePassword = resolve;
      });
    if (msg instanceof BuildSendAdaTxDraftMsg) return draft;
    if (msg instanceof RequestSendAdaTxDraftApprovalMsg)
      return { ...draft, approvalId: "e".repeat(32) };
    if (msg instanceof ConfirmSendAdaTxDraftMsg)
      return {
        operationId: "f".repeat(32),
        txId: draft.bodyHash,
        owner,
        status: "unknown",
      };
    if (msg instanceof GetSidePanelEnabledMsg) return { enabled: false };
    if (msg instanceof GetSidePanelIsSupportedMsg) return { supported: false };
    if (msg instanceof GetCardanoProviderStatusMsg) return {};
    if (msg instanceof DiscardSendAdaTxDraftMsg) return;
    if (msg instanceof GetCardanoTrackedTxStatusMsg)
      return { state: "ready_with_data", txStatus: "pending" };
    throw Error("Unexpected message " + msg.type());
  });
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: jest.fn() } as any,
    { sendMessage: mockSend } as any
  );
  await keyRingStore.waitUntilInitialized();
  const refresh = jest.fn(async () => undefined);
  const financial = observable({
    snapshot: { owner, address, available: "10000000", assets: [] },
    history: {
      contextKey: "A:1",
      snapshot: undefined as any,
      error: undefined,
      refresh,
    },
  });
  const syncProjection = jest.fn(async () => "applied");
  mockStore = {
    keyRingStore,
    chainStore: observable({
      syncNetworkProjection: syncProjection,
      current: {
        chainId: "cardano-preview",
        chainName: "Preview",
        features: ["cardano"],
      },
      chainInfos: [],
    }),
    cardanoQueriesStore: financial,
  };
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  await act(async () => {
    root.render(
      <MemoryRouter>{parent ? <SendPage /> : <CardanoSendPage />}</MemoryRouter>
    );
    await tick();
  });
  const input = async (label: string, value: string) => {
    await act(async () => {
      const el = Array.from(div.querySelectorAll("label"))
        .find((l) => l.textContent?.startsWith(label))!
        .querySelector("input")!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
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
  const render = async (child: React.ReactNode) => {
    await act(async () => {
      root.render(<MemoryRouter>{child}</MemoryRouter>);
      await tick();
    });
  };
  const close = async () => {
    await act(async () => root.unmount());
    div.remove();
  };
  return {
    render,
    syncProjection,
    setNetwork: (chainId: string) => {
      authorityChainId = chainId;
      revision++;
      for (const l of listeners) l({ type: "network-surfaces-sync" });
      runInAction(() => {
        mockStore.chainStore.current = {
          chainId,
          features: chainId.startsWith("cardano") ? ["cardano"] : [],
        };
      });
    },
    getRevision: () => revision,
    listeners,
    refresh,
    div,
    calls,
    financial,
    input,
    click,
    close,
    resolvePassword: (value: boolean) => resolvePassword(value),
  };
}
test("real KeyRing async password false stays inline; same draft confirms once and unknown tracks", async () => {
  const f = await mount();
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.input("Memo", "memo");
    await f.click("Review transaction");
    expect(f.div.textContent).toContain("0.17");
    await f.click("Continue");
    await f.input("Password", "public-test");
    await f.click("Confirm send");
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
    await act(async () => {
      f.resolvePassword(false);
      await tick();
    });
    expect(f.div.textContent).toContain("Invalid password");
    await f.click("Confirm send");
    await act(async () => {
      f.resolvePassword(true);
      await tick();
    });
    expect(
      f.calls.filter((m) => m instanceof BuildSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(f.div.textContent).toContain("Transaction pending");
    expect(f.div.textContent).toContain(draft.bodyHash);
    expect(f.div.textContent).not.toContain("Invalid password");
    expect(f.calls.some((m) => m instanceof GetCardanoTrackedTxStatusMsg)).toBe(
      true
    );
  } finally {
    await f.close();
  }
});
test("cancel discards; owner generation change closes password and fences late password result", async () => {
  const f = await mount();
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    await f.click("Cancel");
    expect(
      f.calls.filter((m) => m instanceof DiscardSendAdaTxDraftMsg)
    ).toHaveLength(1);
    await f.click("Review transaction");
    await f.click("Continue");
    await f.input("Password", "public-test");
    await f.click("Confirm send");
    await act(async () => {
      runInAction(() => {
        f.financial.history.contextKey = "A:3";
      });
      await tick();
      f.resolvePassword(true);
      await tick();
    });
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
    expect(f.div.querySelector('input[type="password"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test("actual Cardano bottom nav direct stake route WalletActions and More omit unsupported actions", async () => {
  const f = await mount();
  try {
    const getAccount = jest.fn(() => {
      throw Error("Cardano must not query Cosmos account");
    });
    mockStore.accountStore = { getAccount };
    mockStore.analyticsStore = { logEvent: jest.fn() };
    mockStore.uiConfigStore = { platform: "chrome" };
    await f.render(<BottomNav />);
    expect(
      Array.from(f.div.querySelectorAll("a,button")).some(
        (e) => e.textContent?.trim() === "Stake"
      )
    ).toBe(false);
    await f.render(<Stake />);
    expect(f.div.querySelector('[data-testid="stake-dashboard"]')).toBeNull();
    expect(f.div.textContent).toContain("Staking is unavailable");
    await f.render(<WalletActions isOpen={true} setIsOpen={jest.fn()} />);
    expect(f.div.textContent).toContain("Send");
    expect(f.div.textContent).toContain("Receive");
    expect(f.div.textContent).not.toMatch(/Bridge|Stake|Buy \/ Sell/);
    await f.render(<MorePage />);
    expect(f.div.textContent).not.toMatch(/IBC Transfer|Bridge|Buy \/ Sell/);
    expect(getAccount).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("actual SendPage retains immutable Cardano shell across Cosmos drift, no mount select or Cosmos queries", async () => {
  const f = await mount(true);
  try {
    expect(
      f.calls.some((m) => m instanceof SelectSelectedChainIfCurrentMsg)
    ).toBe(false);
    await act(async () => {
      f.setNetwork("cosmos-1");
      await tick();
    });
    expect(f.div.textContent).toContain("Requested network: cardano-preview");
    expect(f.div.querySelector('[aria-label="Cardano send"]')).not.toBeNull();
    expect(f.calls.some((m) => m instanceof BuildSendAdaTxDraftMsg)).toBe(
      false
    );
    await f.click("Switch network and review");
    expect(
      f.calls.filter((m) => m instanceof SelectSelectedChainIfCurrentMsg)
    ).toHaveLength(1);
    expect(f.calls.some((m) => m instanceof IssueSignSwitchTicketMsg)).toBe(
      false
    );
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    // Authority ACK advanced but the old balance snapshot did not: no fresh build.
    expect(f.calls.some((m) => m instanceof BuildSendAdaTxDraftMsg)).toBe(
      false
    );
    expect(f.div.textContent).toContain("fresh wallet balances");
  } finally {
    await f.close();
  }
});
test("real mounted issue epoch, focus/visibility/fanout refresh and captured cleanup", async () => {
  const f = await mount(true);
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    const issueIndex = f.calls.findIndex(
      (m) => m instanceof IssueSignSwitchTicketMsg
    );
    expect(issueIndex).toBeGreaterThan(-1);
    expect(
      f.calls
        .slice(issueIndex + 1)
        .some((m) => m instanceof GetSignSwitchTicketValidMsg)
    ).toBe(true);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      for (const l of f.listeners) l({ type: "network-surfaces-sync" });
      await tick();
    });
    await f.click("Continue");
    await f.input("Password", "public-test");
    await f.click("Confirm send");
    const before = f.calls.filter(
      (m) => m instanceof GetSignSwitchTicketValidMsg
    ).length;
    expect(before).toBeGreaterThanOrEqual(3);
    await act(async () => {
      f.resolvePassword(true);
      await tick();
    });
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      true
    );
    expect(
      f.calls.filter((m) => m instanceof GetSignSwitchTicketValidMsg).length
    ).toBeGreaterThanOrEqual(before + 2);
  } finally {
    await f.close();
  }
  expect(
    f.calls
      .filter((m) => m instanceof ClearSignSwitchTicketMsg)
      .every((m) => m.interactionId === draft.draftId)
  ).toBe(true);
});

test.each([true, false, "error"])(
  "held ticket %s over owner replacement cannot confirm",
  async (answer) => {
    const f = await mount(true);
    try {
      await f.input("Recipient", address);
      await f.input("Amount", "2");
      await f.click("Review transaction");
      await f.click("Continue");
      await f.input("Password", "public-test");
      const original = mockSend.getMockImplementation();
      let release!: () => void;
      const held = new Promise<void>((r) => {
        release = r;
      });
      let started = false;
      mockSend.mockImplementation(async (...args: any[]) => {
        if (args[1] instanceof GetSignSwitchTicketValidMsg && !started) {
          started = true;
          await held;
          if (answer === "error") throw Error("old surface transport error");
          return { valid: answer };
        }
        return original(...args);
      });
      await f.click("Confirm send");
      expect(started).toBe(true);
      await act(async () => {
        runInAction(() => {
          f.financial.history.contextKey = "A:new-session";
        });
        await tick();
      });
      await act(async () => {
        release();
        await tick();
      });
      expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
        false
      );
      expect(f.div.textContent).not.toContain("Confirm send");
      expect(
        f.calls
          .filter((m) => m instanceof ClearSignSwitchTicketMsg)
          .every((m) => m.interactionId === draft.draftId)
      ).toBe(true);
    } finally {
      await f.close();
    }
  }
);
test("valid current ticket bridges UI projection lag, still requires fresh double reads", async () => {
  const f = await mount(true);
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    await act(async () => {
      runInAction(() => {
        mockStore.chainStore.current = { chainId: "cosmos-lag", features: [] };
      });
      await tick();
    });
    expect(f.div.textContent).toContain("Continue");
    await f.click("Continue");
    await f.input("Password", "public-test");
    await f.click("Confirm send");
    await act(async () => {
      f.resolvePassword(true);
      await tick();
    });
    expect(
      f.calls.filter((m) => m instanceof ConfirmSendAdaTxDraftMsg)
    ).toHaveLength(1);
    expect(f.div.textContent).toContain("Submission outcome unknown");
  } finally {
    await f.close();
  }
});
test("post-Issue failure compensates own ACK before captured clear; pre-draft failure never compensates", async () => {
  const f = await mount(true);
  try {
    await act(async () => {
      f.setNetwork("cosmos-1");
      await tick();
    });
    await f.click("Switch network and review");
    await act(async () => {
      runInAction(() => {
        f.financial.snapshot = {
          ...f.financial.snapshot,
          owner: { ...owner, authorityRevision: f.getRevision() },
        };
        f.financial.history.contextKey = "A:fresh-network";
      });
      await tick();
    });
    const original = mockSend.getMockImplementation();
    mockSend.mockImplementation(async (...args: any[]) =>
      args[1] instanceof GetSignSwitchTicketValidMsg
        ? { valid: false }
        : original(...args)
    );
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    const compensation = f.calls.findIndex(
      (m) =>
        m instanceof SelectSelectedChainIfCurrentMsg && m.mode === "compensate"
    );
    expect(compensation).toBeGreaterThan(-1);
    expect(
      f.calls.findIndex(
        (m, i) => i > compensation && m instanceof ClearSignSwitchTicketMsg
      )
    ).toBeGreaterThan(compensation);
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
  } finally {
    await f.close();
  }
});
test("first authoritative false refuses password/confirm despite sticky cache", async () => {
  const f = await mount(true);
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    const original = mockSend.getMockImplementation();
    let reads = 0;
    mockSend.mockImplementation(async (...args: any[]) => {
      if (args[1] instanceof GetSignSwitchTicketValidMsg) {
        reads++;
        return { valid: false };
      }
      return original(...args);
    });
    await f.click("Continue");
    await f.input("Password", "public-test");
    await f.click("Confirm send");
    expect(reads).toBe(1);
    expect(
      f.calls.some(
        (m) =>
          m instanceof CheckPasswordMsg || m instanceof ConfirmSendAdaTxDraftMsg
      )
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test("actual Select ABA closes old review/password and only NEW draft can reenter", async () => {
  const f = await mount(true);
  try {
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    await f.click("Continue");
    await f.input("Password", "old-public-password");
    await act(async () => {
      f.setNetwork("cosmos-1");
      await tick();
    });
    expect(f.div.textContent).not.toContain("Confirm send");
    await act(async () => {
      f.setNetwork("cardano-preview");
      runInAction(() => {
        f.financial.snapshot = {
          ...f.financial.snapshot,
          owner: { ...owner, authorityRevision: f.getRevision() },
        };
        f.financial.history.contextKey = "A:after-ABA";
      });
      await tick();
    });
    expect(f.div.textContent).not.toContain("Continue");
    const original = mockSend.getMockImplementation();
    const newId = "9".repeat(32);
    mockSend.mockImplementation(async (...args: any[]) =>
      args[1] instanceof BuildSendAdaTxDraftMsg
        ? { ...draft, draftId: newId }
        : original(...args)
    );
    await f.click("Review transaction");
    expect(
      f.calls
        .filter((m) => m instanceof IssueSignSwitchTicketMsg)
        .map((m) => m.interactionId)
    ).toEqual([draft.draftId, newId]);
    expect(f.calls.some((m) => m instanceof ConfirmSendAdaTxDraftMsg)).toBe(
      false
    );
    await f.click("Continue");
    expect(
      f.div.querySelector('input[type="password"]')?.getAttribute("value")
    ).toBe("");
  } finally {
    await f.close();
  }
});
test("superseded pre-draft CTA syncs committed ACK but never prepares/issues/compensates", async () => {
  const f = await mount(true);
  try {
    await act(async () => {
      f.setNetwork("cosmos-1");
      await tick();
    });
    const original = mockSend.getMockImplementation();
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    mockSend.mockImplementation(async (...args: any[]) => {
      if (args[1] instanceof SelectSelectedChainIfCurrentMsg) await held;
      return original(...args);
    });
    await f.click("Switch network and review");
    await act(async () => {
      await mockStore.keyRingStore.lock();
      await tick();
    });
    await act(async () => {
      release();
      await tick();
    });
    expect(
      f.calls.some(
        (m) =>
          m instanceof BuildSendAdaTxDraftMsg ||
          m instanceof IssueSignSwitchTicketMsg
      )
    ).toBe(false);
    expect(
      f.calls.filter(
        (m) =>
          m instanceof SelectSelectedChainIfCurrentMsg &&
          m.mode === "compensate"
      )
    ).toHaveLength(0);
    expect(f.syncProjection).toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test("original authority already requested skips compensation after fresh Issue failure", async () => {
  const f = await mount(true);
  try {
    await act(async () => {
      runInAction(() => {
        mockStore.chainStore.current = { chainId: "cosmos-lag", features: [] };
      });
      await tick();
    });
    const original = mockSend.getMockImplementation();
    mockSend.mockImplementation(async (...args: any[]) => {
      const msg = args[1];
      if (msg instanceof SelectSelectedChainIfCurrentMsg) {
        f.calls.push(msg);
        runInAction(() => {
          mockStore.chainStore.current = {
            chainId: "cardano-preview",
            features: ["cardano"],
          };
        });
        return {
          status: "selected",
          selection: msg.expectedSelection,
          owner: msg.expectedOwner,
        };
      }
      if (msg instanceof GetSignSwitchTicketValidMsg) return { valid: false };
      return original(...args);
    });
    await f.click("Switch network and review");
    await f.input("Recipient", address);
    await f.input("Amount", "2");
    await f.click("Review transaction");
    expect(f.calls.some((m) => m instanceof IssueSignSwitchTicketMsg)).toBe(
      true
    );
    expect(
      f.calls.filter((m) => m instanceof SelectSelectedChainIfCurrentMsg)
    ).toHaveLength(1);
    expect(
      f.calls.filter(
        (m) =>
          m instanceof SelectSelectedChainIfCurrentMsg &&
          m.mode === "compensate"
      )
    ).toHaveLength(0);
    expect(f.calls.some((m) => m instanceof ClearSignSwitchTicketMsg)).toBe(
      true
    );
  } finally {
    await f.close();
  }
});
test("committed revoked-context ACK syncs projection and never issues/builds/restores", async () => {
  const f = await mount(true);
  try {
    await act(async () => {
      f.setNetwork("cosmos-1");
      await tick();
    });
    const original = mockSend.getMockImplementation();
    mockSend.mockImplementation(async (...args: any[]) => {
      const result = await original(...args);
      return args[1] instanceof SelectSelectedChainIfCurrentMsg
        ? { status: "selected_context_revoked", selection: result.selection }
        : result;
    });
    await f.click("Switch network and review");
    expect(f.syncProjection).toHaveBeenCalled();
    expect(
      f.calls.filter((m) => m instanceof GetSignSwitchContextMsg)
    ).toHaveLength(1);
    expect(
      f.calls.some(
        (m) =>
          m instanceof IssueSignSwitchTicketMsg ||
          m instanceof BuildSendAdaTxDraftMsg ||
          m instanceof ConfirmSendAdaTxDraftMsg
      )
    ).toBe(false);
    expect(
      f.calls.filter(
        (m) =>
          m instanceof SelectSelectedChainIfCurrentMsg &&
          m.mode === "compensate"
      )
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});
