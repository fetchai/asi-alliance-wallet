/**
 * Mobile sign-approval binding matrix (production module + real stores at
 * the BACKGROUND_PORT message seam).
 *
 * This suite drives the production binding module
 * (src/modals/sign/sign-approval-binding.ts — the exact functions
 * modals/sign/index.tsx and providers/interaction-modals-provider/index.tsx
 * call) against the REAL `@keplr-wallet/stores-core`
 * InteractionStore + SignInteractionStore + KeyRingStore instances, composed
 * exactly how `src/stores/root.tsx` composes them (production classes, mobile
 * RNRouterUI + RNEnv edges), with ONLY the background transport replaced by a
 * fake MessageRequester (the wiring-suite harness recipe). waitingData is
 * never assigned by hand: every request enters through
 * GetInteractionWaitingDataArrayMsg refreshes (the refreshData
 * replacement semantics), and every approve/reject is observed as the real
 * ApproveInteractionV2Msg / RejectInteractionMsg the stores send.
 *
 * Cases (the /sign binding — requested owner, chain, payload
 * and interaction ID preserved through UI and approve/reject, including
 * token replacement, ticket revocation and late responses):
 *  1. current-request approve binds id + owner + chain + payload end-to-end
 *     (ApproveInteractionV2Msg),
 *  2. current-request reject binds the captured id,
 *  3. displayed-request replacement (new id after refreshData) blocks stale
 *     approve AND stale reject and keeps the replacement's data,
 *  4. obsolete/replaced approval token blocks approve (the existing V2 guard:
 *     skip on the sign-store path, "Approval request is no longer pending"
 *     on the requireCompletion path),
 *  5. wallet switch between capture and approve blocks approve,
 *  6. wallet lock between capture and approve blocks approve,
 *  7. chain identity switch away from the requested chain blocks approve,
 *  8. late completion: approve resolving after the request was removed /
 *     replaced cannot act on the replacement,
 *  9. close of an old modal (provider displayed-id binding) leaves a
 *     replacement request untouched,
 * 10. cardano generic signing is rejected at capture.
 *
 * Layer note: the modal/provider React components themselves are not
 * rendered here (the mobile jest harness cannot mount the RN UI graph).
 * Everything below the React layer — the production binding functions the
 * components call, on the real stores — runs for real in this suite, and the
 * wiring suite
 * (src/stores/sign-interaction-root-wiring.test.ts) pins the production
 * import/callsite bytes.
 */
import { KeyRingStatus, PlainObject } from "@keplr-wallet/background";
import {
  Bech32Address,
  makeADR36AminoSignDoc,
  SignDocWrapper,
} from "@keplr-wallet/cosmos";
import {
  AuthInfo,
  SignDoc,
  TxBody,
} from "@keplr-wallet/proto-types/cosmos/tx/v1beta1/tx";
import {
  InteractionStore,
  KeyRingStore,
  SignInteractionStore,
} from "@keplr-wallet/stores-core";
import {
  BACKGROUND_PORT,
  Env,
  FnRequestInteraction,
  Message,
  MessageRequester,
  MessageSender,
} from "@keplr-wallet/router";

import { RNRouterUI } from "../../router/rn-router";

// Match RNEnv sender classification without dispatching interactions to the UI.
const produceEnv = (sender: MessageSender): Env => ({
  isInternalMsg:
    sender.id === "react-native" && sender.url === "react-native://internal",
  requestInteraction: (async () => undefined) as FnRequestInteraction,
  sender,
});

import {
  approveCapturedSignRequest,
  assertDisplayedSignPayload,
  assertSignRequestCurrent,
  captureRequestedOwner,
  prepareSignRequest,
  rejectCapturedSignRequest,
  rejectDisplayedSignRequest,
  CapturedSignRequest,
} from "./sign-approval-binding";

// Harness necessity, not a behavior statement (same recipe as the other
// wiring suites): the mobile jest harness cannot parse the ESM-only edges
// behind the `@keplr-wallet/background` root barrel, so the barrel is
// re-pointed at the in-repo builds this suite actually consumes:
// the REAL interaction message classes (ApproveInteractionV2Msg etc.), the
// REAL interaction foreground init/service the InteractionStore
// installs on the router, the REAL interaction types, and the REAL keyring
// message classes + types. Everything else — stores-core, cosmos
// SignDocWrapper, router, mobile RNRouterUI/RNEnv — is loaded for real.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/build/interaction/messages.js"),
  ...jest.requireActual(
    "../../../../background/build/interaction/foreground/index.js"
  ),
  ...jest.requireActual("../../../../background/build/interaction/types.js"),
  ...jest.requireActual("../../../../background/build/keyring/messages.js"),
  ...jest.requireActual("../../../../background/build/keyring/types.js"),
}));
// ESM-only Cardano SDK edges behind the stores barrel (loaded by the
// stores-core tokens projection); no Cardano code path is exercised here.
jest.mock("@cardano-sdk/web-extension", () => ({
  createPersistentCacheStorage: jest.fn(),
}));
jest.mock("@cardano-sdk/tx-construction", () => ({
  CIP20: {},
  minAdaRequired: jest.fn(),
}));
jest.mock("@cardano-sdk/key-management", () => ({
  AddressType: {},
  KeyRole: {},
}));
// Both @cosmjs/encoding copies are stubbed with Buffer-level semantics
// (hoisted root copy pulls an ESM-only @scure/base copy the harness cannot
// parse). No @cosmjs code path is exercised by these tests.
jest.mock("../../../../../node_modules/@cosmjs/encoding", () => ({
  fromHex: (hex: string) => Buffer.from(hex, "hex"),
  toHex: (data: Uint8Array) => Buffer.from(data).toString("hex"),
  fromBase64: (base64: string) => Buffer.from(base64, "base64"),
  toBase64: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  fromUtf8: (utf8: string) => Buffer.from(utf8, "utf8"),
  toUtf8: (data: Uint8Array) => Buffer.from(data).toString("utf8"),
  toAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  fromAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  toBech32: (prefix: string, _data: Uint8Array) => `${prefix}1stub`,
  fromBech32: (address: string) => ({
    prefix: address.split("1")[0],
    data: new Uint8Array(),
  }),
  Bech32: {
    encode: () => "stub",
    decode: () => ({ prefix: "", data: new Uint8Array() }),
  },
  JsonSerialized: {},
}));

const PASSWORD = "test-password";
const FETCH_CHAIN_ID = "fetchhub-4";
const COSMOS_CHAIN_ID = "cosmoshub-4";
const FETCH_OWNER = "fetch1ownerAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const FETCH_RECIPIENT = "fetch1recipientBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const FETCH_RECIPIENT_REPLACED = "fetch1replacedCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const WC_ORIGIN = "https://keplr_wc_virtual.session-deadbeef/";

const chains = [
  { chainId: FETCH_CHAIN_ID },
  { chainId: COSMOS_CHAIN_ID },
  { chainId: "cardano-mainnet", features: ["cardano"] as const },
];

function aminoSignDoc(
  chainId: string,
  amount: string,
  memo: string,
  recipient: string
) {
  return {
    chain_id: chainId,
    account_number: "5",
    sequence: "2",
    fee: { gas: "80000", amount: [{ denom: "afet", amount: "2000" }] },
    msgs: [
      {
        type: "cosmos-sdk/MsgSend",
        value: {
          from_address: FETCH_OWNER,
          to_address: recipient,
          amount: [{ denom: "afet", amount }],
        },
      },
    ],
    memo,
  };
}

type WaitingEntry = {
  id: string;
  type: string;
  isInternal: boolean;
  tabId: number | undefined;
  windowId: number | undefined;
  uri: string;
  data: {
    origin: string;
    chainId: string;
    mode: "amino";
    signer: string;
    pubKey: Uint8Array;
    signDoc: ReturnType<typeof aminoSignDoc>;
    signOptions: Record<string, unknown>;
    keyType: string;
    keyInsensitive: PlainObject;
    eip712?: unknown;
  };
};

function waitingSign(
  id: string,
  opts: {
    chainId?: string;
    amount?: string;
    memo?: string;
    recipient?: string;
    origin?: string;
    isInternal?: boolean;
  } = {}
): WaitingEntry {
  const chainId = opts.chainId ?? FETCH_CHAIN_ID;
  return {
    id,
    type: "request-sign-cosmos",
    isInternal: opts.isInternal ?? false,
    tabId: undefined,
    windowId: undefined,
    uri: opts.origin ?? WC_ORIGIN,
    data: {
      origin: opts.origin ?? WC_ORIGIN,
      chainId,
      mode: "amino",
      signer: FETCH_OWNER,
      pubKey: Uint8Array.from([2, 1, 2, 3]),
      signDoc: aminoSignDoc(
        chainId,
        opts.amount ?? "1500000",
        opts.memo ?? "m1",
        opts.recipient ?? FETCH_RECIPIENT
      ),
      signOptions: {},
      keyType: "mnemonic",
      keyInsensitive: {},
    },
  };
}

type FakeKeyInfo = {
  id: string;
  name: string;
  type: string;
  isSelected: boolean;
  insensitive: PlainObject;
};

/**
 * Fake background transport at the BACKGROUND_PORT message seam: it owns the
 * interaction tickets (what GetInteractionWaitingDataArrayMsg returns and what
 * approve/reject consume) and the keyring projection. Ticket removals notify
 * the store exactly like the background pushes
 * PushInteractionDataMsg to the foreground InteractionStore.
 */
class FakeRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  readonly ports: string[] = [];
  waiting: WaitingEntry[] = [];
  keyInfos: FakeKeyInfo[] = [];
  status: KeyRingStatus | "empty" = "unlocked";
  approveDelayMs = 0;
  onWaitingChanged: (() => void) | undefined;

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    this.ports.push(port);
    this.messages.push(msg);
    if (msg.type() === "approve-interaction-v2" && this.approveDelayMs > 0) {
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          try {
            resolve(this.handle(msg) as never);
          } catch (e) {
            reject(e);
          }
        }, this.approveDelayMs);
      });
    }
    return Promise.resolve(this.handle(msg) as never);
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }

  types(): string[] {
    return this.messages.map((msg) => msg.type());
  }

  resetMessages(): void {
    this.messages.length = 0;
    this.ports.length = 0;
  }

  /** Background-side replacement: drop old tickets, install new ones. */
  replaceWaiting(next: WaitingEntry[]): void {
    this.waiting = next;
    this.onWaitingChanged?.();
  }

  private handle(msg: Message<unknown>): unknown {
    const payload = msg as unknown as Record<string, unknown>;

    switch (msg.type()) {
      case "GetInteractionWaitingDataArrayMsg":
        return this.waiting.slice();
      case "approve-interaction-v2": {
        const id = payload["id"] as string;
        if (!this.waiting.some((entry) => entry.id === id)) {
          // Background semantics: the ticket is gone (revoked by
          // replacement/approval elsewhere) — late completes fail here.
          throw new Error("no such interaction ticket");
        }
        this.waiting = this.waiting.filter((entry) => entry.id !== id);
        this.onWaitingChanged?.();
        return undefined;
      }
      case "reject-interaction": {
        const id = payload["id"] as string;
        this.waiting = this.waiting.filter((entry) => entry.id !== id);
        this.onWaitingChanged?.();
        return undefined;
      }
      case "get-keyring-status":
        return {
          status: this.status,
          keyInfos: this.keyInfos,
          needMigration: false,
          isMigrating: false,
        };
      case "get-keyring-status-only":
        return { status: this.status };
      case "select-keyring": {
        this.keyInfos = this.keyInfos.map((keyInfo) => ({
          ...keyInfo,
          isSelected: keyInfo.id === payload["vaultId"],
        }));
        return { status: this.status, keyInfos: this.keyInfos };
      }
      case "lock-keyring":
        this.status = "locked";
        return { status: this.status };
      case "unlock-keyring":
        if (payload["password"] !== PASSWORD) throw new Error("wrong password");
        this.status = "unlocked";
        return { status: this.status, keyInfos: this.keyInfos };
      default:
        throw new Error(`unexpected message type: ${msg.type()}`);
    }
  }
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function makeHarness(initial: WaitingEntry[] = []) {
  const requester = new FakeRequester();
  requester.waiting = initial;
  requester.keyInfos = [
    {
      id: "vault-1",
      name: "account-1",
      type: "mnemonic",
      isSelected: true,
      insensitive: { keyRingName: "account-1" },
    },
    {
      id: "vault-2",
      name: "account-2",
      type: "privateKey",
      isSelected: false,
      insensitive: { keyRingName: "account-2" },
    },
  ];

  // Exactly the composition src/stores/root.tsx builds: the
  // stores-core InteractionStore(router, msgRequester) + the real mobile
  // RNRouterUI edge (produceEnv mirrors the real RNEnv.produceEnv shape) and
  // SignInteractionStore(interactionStore). Only the background transport is
  // the fake (the seam this suite observes).
  const router = new RNRouterUI(produceEnv);
  const interactionStore = new InteractionStore(router, requester);
  const signInteractionStore = new SignInteractionStore(interactionStore);
  const keyRingStore = new KeyRingStore(
    { dispatchEvent: (_type: string) => undefined },
    requester
  );
  requester.onWaitingChanged = () =>
    interactionStore.onInteractionDataReceived();

  return { requester, interactionStore, signInteractionStore, keyRingStore };
}

async function boot(harness: ReturnType<typeof makeHarness>) {
  await harness.keyRingStore.waitUntilInitialized();
  // Let the InteractionStore's initial refreshData settle.
  for (let i = 0; i < 20; i++) {
    if (harness.interactionStore.isInitialized) break;
    await tick(0);
  }
  await settle(harness);
}

/** Let background pushes -> refreshData -> store.data settle. */
async function settle(harness: ReturnType<typeof makeHarness>) {
  for (let i = 0; i < 40; i++) {
    await tick(10);
    const storeIds = harness.interactionStore.data.map((d) => d.id).join("/");
    const bgIds = harness.requester.waiting.map((w) => w.id).join("/");
    if (storeIds === bgIds) break;
  }
}

function captureCurrent(harness: ReturnType<typeof makeHarness>): {
  captured: CapturedSignRequest;
  validateOwner: () => void;
  stopObserving: () => void;
} {
  const captured = prepareSignRequest(
    chains,
    harness.signInteractionStore.waitingData
  );
  // Exactly what the modal does on render: capture the requested owner over
  // the keyRingStore and start the synchronous mobx fence.
  const validateOwner = captureRequestedOwner(harness.keyRingStore);
  const stopObserving = validateOwner.observe();
  return { captured, validateOwner, stopObserving };
}

describe("current-request approve binds id + owner + chain + payload at the message seam", () => {
  it("approveCapturedSignRequest emits exactly one ApproveInteractionV2Msg bound to the captured request", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-1");

    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    // The UI flow: the user's fee edit lands in a same-chain,
    // same-mode payload (payload identity preserved), then approve goes
    // through the production binding -> the production store -> seam message.
    const edited = SignDocWrapper.fromAminoSignDoc({
      ...wrapper.aminoSignDoc,
      fee: { gas: "120000", amount: [{ denom: "afet", amount: "3000" }] },
      memo: "edited memo",
    });

    let proceedNext: boolean | undefined;
    await approveCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      edited,
      validateOwner,
      (next) => {
        proceedNext = next;
      }
    );

    const approves = harness.requester.typed("approve-interaction-v2");
    expect(approves.length).toBe(1);
    expect(approves[0]["id"]).toBe("sign-1");
    expect(approves[0]["requireCompletion"]).toBe(false);
    const result = approves[0]["result"] as Record<string, unknown>;
    expect(result["signature"]).toBeUndefined();
    const newSignDoc = result["newSignDoc"] as Record<string, unknown>;
    // Requested chain + payload preserved through approve; the edited fee is
    // the displayed payload that leaves the UI.
    expect(newSignDoc["chain_id"]).toBe(FETCH_CHAIN_ID);
    expect(newSignDoc["memo"]).toBe("edited memo");
    expect(newSignDoc["fee"]).toEqual({
      gas: "120000",
      amount: [{ denom: "afet", amount: "3000" }],
    });
    const msgs = newSignDoc["msgs"] as Record<
      string,
      Record<string, unknown>
    >[];
    expect(msgs[0]["value"]).toEqual({
      from_address: FETCH_OWNER,
      to_address: FETCH_RECIPIENT,
      amount: [{ denom: "afet", amount: "1500000" }],
    });
    // Owner binding: the captured unlocked keyring was initialized before
    // the approve message (and the approve never carries secrets).
    expect(
      harness.requester.types().indexOf("get-keyring-status")
    ).toBeLessThan(harness.requester.types().indexOf("approve-interaction-v2"));
    expect(JSON.stringify(approves[0])).not.toContain(PASSWORD);
    expect(proceedNext).toBe(false);
    expect(harness.signInteractionStore.waitingData).toBeUndefined();
    expect(harness.requester.ports.every((p) => p === BACKGROUND_PORT)).toBe(
      true
    );
  });
});

describe("current-request reject binds the captured id", () => {
  it("rejectCapturedSignRequest emits RejectInteractionMsg with exactly the captured id", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    harness.requester.resetMessages();

    const rejected = await rejectCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      validateOwner
    );
    await settle(harness);

    expect(rejected).toBe(true);
    const rejects = harness.requester.typed("reject-interaction");
    expect(rejects.length).toBe(1);
    expect(rejects[0]["id"]).toBe("sign-1");
    expect(harness.requester.typed("reject-interaction-v2").length).toBe(0);
    expect(harness.signInteractionStore.waitingData).toBeUndefined();
  });
});

describe("displayed-request replacement blocks stale approve/reject and keeps the replacement", () => {
  it("rejects a prior wrapper even with the replacement's current ID, chain and mode", async () => {
    const harness = makeHarness([waitingSign("previous")]);
    await boot(harness);
    const previous =
      harness.signInteractionStore.waitingData?.data.signDocWrapper;
    if (!previous) throw new Error("Missing prior sign doc");

    harness.requester.replaceWaiting([
      waitingSign("current", {
        amount: "3000000",
        recipient: FETCH_RECIPIENT_REPLACED,
      }),
    ]);
    await settle(harness);
    const { captured, validateOwner, stopObserving } = captureCurrent(harness);
    try {
      await expect(
        approveCapturedSignRequest(
          harness.signInteractionStore,
          captured,
          previous,
          validateOwner
        )
      ).rejects.toThrow("payload_changed");
      expect(harness.requester.typed("approve-interaction-v2")).toHaveLength(0);
      expect(harness.signInteractionStore.waitingData?.id).toBe("current");
    } finally {
      stopObserving();
    }
  });

  it("new waitingData id after refreshData blocks stale approve and stale reject; replacement data untouched", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);

    // Replacement semantics: a fresh ticket (new id) under refresh.
    harness.requester.replaceWaiting([
      waitingSign("sign-2", {
        amount: "3000000",
        memo: "m2",
        recipient: FETCH_RECIPIENT_REPLACED,
      }),
    ]);
    await settle(harness);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-2");
    harness.requester.resetMessages();

    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;
    await expect(
      approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        wrapper,
        validateOwner
      )
    ).rejects.toThrow("interaction_replaced");

    const staleReject = await rejectCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      validateOwner
    );

    expect(staleReject).toBe(false);
    expect(harness.requester.typed("approve-interaction-v2").length).toBe(0);
    expect(harness.requester.typed("reject-interaction").length).toBe(0);
    // The replacement keeps its ticket and its exact data.
    const waiting = harness.signInteractionStore.waitingData;
    expect(waiting?.id).toBe("sign-2");
    const msgs = waiting?.data.signDocWrapper.aminoSignDoc
      .msgs as unknown as Record<string, Record<string, unknown>>[];
    expect((msgs[0]["value"] as Record<string, unknown>)["to_address"]).toBe(
      FETCH_RECIPIENT_REPLACED
    );
    expect(harness.requester.waiting.map((w) => w.id)).toEqual(["sign-2"]);
  });
});

describe("immutable sign document binding", () => {
  const original = waitingSign("sign-original");

  it("allows direct memo and fee edits while binding the message bytes and signer sequence", () => {
    const direct = (messageByte: number, sequence: string, memo: string) =>
      SignDocWrapper.fromDirectSignDoc(
        SignDoc.fromPartial({
          chainId: FETCH_CHAIN_ID,
          accountNumber: "5",
          bodyBytes: TxBody.encode(
            TxBody.fromPartial({
              memo,
              messages: [
                {
                  typeUrl: "/cosmos.bank.v1beta1.MsgSend",
                  value: Uint8Array.of(messageByte),
                },
              ],
            })
          ).finish(),
          authInfoBytes: AuthInfo.encode(
            AuthInfo.fromPartial({
              signerInfos: [{ sequence }],
              fee: { gasLimit: memo ? "120000" : "80000", payer: FETCH_OWNER },
            })
          ).finish(),
        })
      );
    const captured = prepareSignRequest(chains, {
      ...original,
      data: {
        ...original.data,
        mode: "direct",
        signDocWrapper: direct(1, "2", ""),
      },
    });

    expect(() =>
      assertDisplayedSignPayload(captured, direct(1, "2", "edit"))
    ).not.toThrow();
    expect(() =>
      assertDisplayedSignPayload(captured, direct(2, "2", "edit"))
    ).toThrow("payload_changed");
    expect(() =>
      assertDisplayedSignPayload(captured, direct(1, "3", "edit"))
    ).toThrow("payload_changed");
  });

  it("binds exact ADR-36 data to its requested Cosmos chain", () => {
    const signer = new Bech32Address(new Uint8Array(20)).toBech32("fetch");
    const adr36 = (data: string) =>
      SignDocWrapper.fromAminoSignDoc(makeADR36AminoSignDoc(signer, data));
    const captured = prepareSignRequest(chains, {
      ...original,
      data: { ...original.data, signer, signDocWrapper: adr36("original") },
    });
    expect(captured.requestedChainId).toBe(FETCH_CHAIN_ID);
    expect(() =>
      assertDisplayedSignPayload(captured, adr36("original"))
    ).not.toThrow();
    expect(() =>
      assertDisplayedSignPayload(captured, adr36("replacement"))
    ).toThrow("payload_changed");
  });
});

describe("Cosmos Ledger approval handoff", () => {
  const ledgerRequest = () => {
    const request = waitingSign("ledger");
    request.data.keyType = "ledger";
    return request;
  };
  const signature = Uint8Array.from({ length: 64 }, () => 3);

  it("rejects typed data on the captured ID before BLE or approval", async () => {
    const waiting = ledgerRequest();
    waiting.data.eip712 = { domain: { chainId: "9001" }, primaryType: "Tx" };
    const harness = makeHarness([waiting]);
    await boot(harness);
    const { captured, validateOwner, stopObserving } = captureCurrent(harness);
    const signLedger = jest.fn(async () => signature);
    try {
      await expect(
        approveCapturedSignRequest(
          harness.signInteractionStore,
          captured,
          SignDocWrapper.fromAminoSignDoc(waiting.data.signDoc),
          validateOwner,
          undefined,
          signLedger
        )
      ).rejects.toThrow("EIP-712");
      expect(signLedger).not.toHaveBeenCalled();
      expect(harness.requester.typed("approve-interaction-v2")).toHaveLength(0);
      expect(harness.requester.typed("reject-interaction")).toEqual([
        expect.objectContaining({ id: waiting.id }),
      ]);
    } finally {
      stopObserving();
    }
  });

  it("submits the actual returned device signature with the captured document", async () => {
    const waiting = ledgerRequest();
    const harness = makeHarness([waiting]);
    await boot(harness);
    const { captured, validateOwner, stopObserving } = captureCurrent(harness);
    try {
      const wrapper = SignDocWrapper.fromAminoSignDoc(waiting.data.signDoc);
      const signLedger = jest.fn(async () => signature);
      await approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        wrapper,
        validateOwner,
        undefined,
        signLedger
      );
      expect(signLedger).toHaveBeenCalledWith(
        wrapper,
        expect.objectContaining({ pubKey: waiting.data.pubKey }),
        expect.any(Function)
      );
      expect(harness.requester.typed("approve-interaction-v2")).toEqual([
        expect.objectContaining({
          id: waiting.id,
          result: { newSignDoc: waiting.data.signDoc, signature },
        }),
      ]);
    } finally {
      stopObserving();
    }
  });

  it("revalidates after asynchronous signing and leaves a replacement untouched", async () => {
    const waiting = ledgerRequest();
    const harness = makeHarness([waiting]);
    await boot(harness);
    const { captured, validateOwner, stopObserving } = captureCurrent(harness);
    try {
      const wrapper = SignDocWrapper.fromAminoSignDoc(waiting.data.signDoc);
      const approval = approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        wrapper,
        validateOwner,
        undefined,
        async () => {
          harness.requester.replaceWaiting([waitingSign("replacement")]);
          await settle(harness);
          return signature;
        }
      );
      await expect(approval).rejects.toThrow("interaction_replaced");
      expect(harness.requester.typed("approve-interaction-v2")).toHaveLength(0);
      expect(harness.signInteractionStore.waitingData?.id).toBe("replacement");
    } finally {
      stopObserving();
    }
  });
});

describe("obsolete/replaced approval token blocks approve", () => {
  it("a second approve over the same token sends nothing (existing V2 obsolete-token guard on the sign path)", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    const first = approveCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      wrapper,
      validateOwner
    );
    const second = approveCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      wrapper,
      validateOwner
    );
    await Promise.all([first, second]);
    await settle(harness);

    const approves = harness.requester.typed("approve-interaction-v2");
    expect(approves.length).toBe(1);
    expect(approves[0]["id"]).toBe("sign-1");
  });

  it("requireCompletion path of the store throws 'Approval request is no longer pending' for an obsolete token", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    await approveCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      wrapper,
      validateOwner
    );
    await settle(harness);

    // The approveWithProceedNextV2 requireCompletion guard: a token
    // that is no longer pending (consumed/replaced) throws, never re-sends.
    harness.requester.resetMessages();
    await expect(
      harness.interactionStore.approveWithProceedNextV2(
        captured.id,
        { newSignDoc: wrapper.aminoSignDoc },
        () => undefined,
        { requireCompletion: true }
      )
    ).rejects.toThrow("Approval request is no longer pending");
    expect(harness.requester.typed("approve-interaction-v2").length).toBe(0);
  });
});

describe("wallet switch/lock after capture blocks approve", () => {
  it("switching the selected wallet between capture and approve blocks approve (wallet_changed)", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    await harness.keyRingStore.selectKeyRing("vault-2");
    harness.requester.resetMessages();

    await expect(
      approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        wrapper,
        validateOwner
      )
    ).rejects.toThrow("wallet_changed");
    expect(harness.requester.typed("approve-interaction-v2").length).toBe(0);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-1");

    // And the captured-id reject is owner-bound too: it refuses to act with a
    // stale owner instead of touching the still-pending request.
    const rejected = await rejectCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      validateOwner
    );
    expect(rejected).toBe(false);
    expect(harness.requester.typed("reject-interaction").length).toBe(0);
  });

  it("locking the wallet between capture and approve blocks approve (wallet_changed)", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    await harness.keyRingStore.lock();
    harness.requester.resetMessages();

    await expect(
      approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        wrapper,
        validateOwner
      )
    ).rejects.toThrow("wallet_changed");
    expect(harness.requester.typed("approve-interaction-v2").length).toBe(0);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-1");
  });
});

describe("chain identity switch blocks approve", () => {
  it("a payload whose chain identity left the requested chain is blocked by the binding, and the store blocks it too", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);

    const otherChainDoc = aminoSignDoc(
      COSMOS_CHAIN_ID,
      "1500000",
      "m1",
      FETCH_RECIPIENT
    );
    const crossChainWrapper = SignDocWrapper.fromAminoSignDoc(otherChainDoc);

    // Production binding layer: payload chain identity must equal the
    // requested chain.
    expect(() =>
      assertDisplayedSignPayload(captured, crossChainWrapper)
    ).toThrow("chain_changed");
    // Production approve path never reaches the seam with it.
    harness.requester.resetMessages();
    await expect(
      approveCapturedSignRequest(
        harness.signInteractionStore,
        captured,
        crossChainWrapper,
        validateOwner
      )
    ).rejects.toThrow("chain_changed");
    expect(harness.requester.typed("approve-interaction-v2").length).toBe(0);

    // And a waiting request whose chainId no longer matches the capture is
    // currentness-blocked at the binding as well.
    expect(() =>
      assertSignRequestCurrent(captured, {
        id: captured.id,
        isInternal: false,
        data: {
          ...waitingSign(captured.id).data,
          chainId: COSMOS_CHAIN_ID,
          origin: WC_ORIGIN,
          signer: FETCH_OWNER,
          keyType: "mnemonic",
          mode: "amino",
          signDocWrapper: crossChainWrapper,
        },
      })
    ).toThrow("chain_changed");
  });
});

describe("late completion cannot act on the replacement", () => {
  it("approve resolving after the ticket was replaced leaves the replacement untouched", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const { captured, validateOwner } = await captureCurrent(harness);
    const wrapper = harness.signInteractionStore.waitingData?.data
      .signDocWrapper as SignDocWrapper;

    // Slow transport: the approve message is in flight when the background
    // replaces the ticket (revocation + fresh request while we were waiting).
    harness.requester.approveDelayMs = 60;
    const approving = approveCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      wrapper,
      validateOwner
    );
    await tick(10);
    harness.requester.replaceWaiting([
      waitingSign("sign-2", { memo: "m2", amount: "3000000" }),
    ]);
    await settle(harness);

    // The in-flight late completion fails against the revoked ticket...
    await expect(approving).rejects.toThrow("no such interaction ticket");
    await settle(harness);

    // ...and cannot act on the replacement: no approve/reject ever names
    // sign-2, and the replacement stays pending with its own data.
    const approveIds = harness.requester
      .typed("approve-interaction-v2")
      .map((msg) => msg["id"]);
    expect(approveIds).toEqual(["sign-1"]);
    expect(harness.requester.typed("reject-interaction").length).toBe(0);
    const waiting = harness.signInteractionStore.waitingData;
    expect(waiting?.id).toBe("sign-2");
    expect(waiting?.data.signDocWrapper.aminoSignDoc.memo).toBe("m2");

    // Late reject/close attempts on the captured id also miss the replacement.
    const rejected = await rejectCapturedSignRequest(
      harness.signInteractionStore,
      captured,
      validateOwner
    );
    expect(rejected).toBe(false);
    const displayedClosed = await rejectDisplayedSignRequest(
      harness.signInteractionStore,
      captured.id
    );
    expect(displayedClosed).toBe(false);
    expect(harness.requester.typed("reject-interaction").length).toBe(0);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-2");
  });
});

describe("close of an old modal leaves a replacement request untouched", () => {
  it("provider displayed-id close binding: only the displayed interaction is rejected", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);

    // The provider renders close bound to the id displayed at render time.
    const displayedId = harness.signInteractionStore.waitingData?.id;
    expect(displayedId).toBe("sign-1");

    // A replacement appeared meanwhile (new modal content, new ticket).
    harness.requester.replaceWaiting([waitingSign("sign-2", { memo: "m2" })]);
    await settle(harness);
    harness.requester.resetMessages();

    const closed = await rejectDisplayedSignRequest(
      harness.signInteractionStore,
      displayedId
    );
    expect(closed).toBe(false);
    expect(harness.requester.typed("reject-interaction").length).toBe(0);
    expect(harness.signInteractionStore.waitingData?.id).toBe("sign-2");

    // Closing while it IS the displayed one works, bound to that single id.
    const displayedNow = harness.signInteractionStore.waitingData?.id;
    const closedNow = await rejectDisplayedSignRequest(
      harness.signInteractionStore,
      displayedNow
    );
    await settle(harness);
    expect(closedNow).toBe(true);
    const rejects = harness.requester.typed("reject-interaction");
    expect(rejects.length).toBe(1);
    expect(rejects[0]["id"]).toBe("sign-2");
    expect(harness.signInteractionStore.waitingData).toBeUndefined();
  });
});

describe("capture-time contract (Cardano + unknown chain + WC origin)", () => {
  it("cardano generic signing is rejected at capture (/sign binding)", async () => {
    const harness = makeHarness([
      waitingSign("sign-1", { chainId: "cardano-mainnet" }),
    ]);
    await boot(harness);
    expect(() =>
      prepareSignRequest(chains, harness.signInteractionStore.waitingData)
    ).toThrow("unsupported_signing_capability");
  });

  it("a requested chain that is not in the wallet registry is rejected at capture", async () => {
    const harness = makeHarness([
      waitingSign("sign-1", { chainId: "unknown-chain-1" }),
    ]);
    await boot(harness);
    expect(() =>
      prepareSignRequest(chains, harness.signInteractionStore.waitingData)
    ).toThrow("unknown_chain");
  });

  it("the waiting data carries the WalletConnect origin for the modal display", async () => {
    const harness = makeHarness([waitingSign("sign-1")]);
    await boot(harness);
    const captured = prepareSignRequest(
      chains,
      harness.signInteractionStore.waitingData
    );
    expect(captured.origin).toBe(WC_ORIGIN);
    expect(captured.id).toBe("sign-1");
    expect(captured.requestedChainId).toBe(FETCH_CHAIN_ID);
    expect(captured.signer).toBe(FETCH_OWNER);
    expect(captured.payloadMode).toBe("amino");
    expect(captured.isInternal).toBe(false);
  });
});
