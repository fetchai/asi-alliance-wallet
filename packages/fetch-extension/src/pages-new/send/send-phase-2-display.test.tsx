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
    if (msg instanceof GetCardanoProviderStatusMsg) return {};
    if (msg instanceof DiscardSendAdaTxDraftMsg) return;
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
afterEach(() => {
  jest.useRealTimers();
});

describe("Immutable Cardano review display", () => {
  it("shows formatted amount in review card and in cardano modal summary", async () => {
    const assetId = "ab".repeat(28) + "aa";
    const f = await fixture({
      assets: [
        { assetId, quantity: "10000000000000000", decimals: 18, ticker: "TOK" },
      ],
    });
    try {
      const select = f.div.querySelector("select")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLSelectElement.prototype,
          "value"
        )!.set!.call(select, assetId);
        select.dispatchEvent(new Event("change", { bubbles: true }));
        await tick();
      });
      await f.review("0.000999999");
      expect(f.div.textContent).toContain("0.001 TOK");
      expect(f.div.textContent).toContain("999999000000000 base units");
      await f.click("Continue");
      expect(f.div.textContent).toContain("0.001 TOK");
      expect(
        f.calls.find((m) => m instanceof BuildSendAdaTxDraftMsg)?.assets?.[0]
          .amount
      ).toBe("999999000000000");
    } finally {
      await f.close();
    }
  });
  it("passes self-send warningText to AddressInput when recipient matches account and has no recipient error", async () => {
    const f = await fixture();
    try {
      await f.input("Recipient", address);
      expect(f.div.textContent).toContain("You are sending to your own wallet");
    } finally {
      await f.close();
    }
  });
  it("does not pass self-send warningText when recipient matches account but recipient has an error", async () => {
    const f = await fixture();
    try {
      await f.input("Recipient", address.slice(0, -1) + "z");
      await f.input("Amount", "2");
      await f.click("Review transaction");
      expect(f.div.textContent).not.toContain(
        "You are sending to your own wallet"
      );
      expect(f.calls.some((m) => m instanceof BuildSendAdaTxDraftMsg)).toBe(
        false
      );
    } finally {
      await f.close();
    }
  });
});
