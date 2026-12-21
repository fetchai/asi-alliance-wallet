/**
 * Production currentness / owner / chain / payload binding for the
 * mobile signing approval path (modals/sign + providers/interaction-modals-provider).
 *
 * Mirrors the reference wiring of the fetch-extension sign page
 * (pages-new/sign/prepare-sign-request.ts, pages-new/sign/index.tsx and
 * utils/requested-chain.ts — read-only reference, not imported from mobile):
 *  - the displayed request is captured once per interaction id,
 *  - approve goes ONLY through the
 *    `signInteractionStore.approveWithProceedNext(capturedId, wrapper,
 *    signature | undefined, afterFn, { validate })`, and the `validate`
 *    currentness hook re-checks the captured interaction id + requested chain
 *    identity + captured keyring owner (selectedKeyInfo identity + unlocked
 *    status) + displayed payload before the store sends,
 *  - reject/close/unmount bind ONLY the captured interaction id through the
 *    `rejectWithProceedNext(id, afterFn)` behind a currentness guard,
 *    so an old modal can never reject a replacement or an unrelated request.
 *
 * The `SignInteractionData` carries the requesting origin (mobile
 * WalletConnect requests surface the virtual session URL as `origin`), so the
 * binding needs no extra origin/approval fields. What it has to guarantee is
 * the currentness contract: the requested owner, chain, payload and
 * interaction ID stay bound through UI refresh and approve/reject, including
 * token replacement, ticket revocation and late responses.
 */
import { ChainIdHelper, SignDocWrapper } from "@keplr-wallet/cosmos";
import { sortedJsonByKeyStringify } from "@keplr-wallet/common";
import type { PlainObject } from "@keplr-wallet/background";
import { reaction } from "mobx";

/**
 * Structural view over the `SignInteractionStore.waitingData`
 * (packages/stores-core/src/core/interaction/sign.ts). Kept structural so the
 * production store instance flows in without re-exporting store internals.
 */
export type SignWaitingRequest = {
  readonly id: string;
  readonly isInternal: boolean;
  readonly data: {
    readonly chainId: string;
    readonly origin: string;
    readonly signer: string;
    readonly keyType: string;
    readonly keyInsensitive: PlainObject;
    readonly pubKey: Uint8Array;
    readonly mode: "amino" | "direct";
    readonly signDocWrapper: SignDocWrapper;
    readonly eip712?: unknown;
  };
};

/** Chain rows the requested chain identity is resolved against. */
export type RequestedChainCandidate = {
  readonly chainId: string;
  readonly features?: readonly string[];
};

/** The keyring projection captured as the requested owner. */
export type RequestedOwner = {
  readonly selectedKeyInfo?: { readonly id: string };
  readonly status: string;
};

/** Minimal store surface the binding drives (never a fake store). */
export type SignInteractionStoreLike = {
  readonly waitingData: SignWaitingRequest | undefined;
  approveWithProceedNext(
    id: string,
    newSignDocWrapper: SignDocWrapper,
    signature: Uint8Array | undefined,
    afterFn: (proceedNext: boolean) => void | Promise<void>,
    options: {
      preDelay?: number;
      validate?: () => void;
    }
  ): Promise<void>;
  rejectWithProceedNext(
    id: string,
    afterFn: (proceedNext: boolean) => void | Promise<void>
  ): Promise<void>;
};

/** The displayed request captured once by the modal (frozen per id). */
export type CapturedSignRequest = {
  readonly id: string;
  readonly requestedChainId: string;
  readonly origin: string;
  readonly signer: string;
  readonly isInternal: boolean;
  readonly payloadMode: "amino" | "direct";
  readonly isADR36: boolean;
  readonly keyType: string;
  readonly isTypedData: boolean;
  readonly incomingPayload: string;
  readonly immutablePayload: string;
};

function fullPayload(wrapper: SignDocWrapper): string {
  return wrapper.mode === "amino"
    ? sortedJsonByKeyStringify(wrapper.aminoSignDoc)
    : JSON.stringify(Array.from(wrapper.protoSignDoc.toBytes()));
}

function immutablePayload(wrapper: SignDocWrapper): string {
  if (wrapper.isADR36SignDoc) return fullPayload(wrapper);
  if (wrapper.mode === "amino") {
    const { fee, ...doc } = wrapper.aminoSignDoc;
    return sortedJsonByKeyStringify({
      ...doc,
      memo: undefined,
      fee: { ...fee, amount: undefined, gas: undefined },
    });
  }

  const { signDoc, txBody, authInfo } = wrapper.protoSignDoc;
  const body = { ...txBody, memo: undefined };
  if (!("authInfoBytes" in signDoc)) {
    return sortedJsonByKeyStringify({ ...signDoc, bodyBytes: undefined, body });
  }
  return sortedJsonByKeyStringify({
    ...signDoc,
    bodyBytes: undefined,
    authInfoBytes: undefined,
    body,
    authInfo: {
      ...authInfo,
      fee: {
        payer: authInfo.fee?.payer ?? "",
        granter: authInfo.fee?.granter ?? "",
      },
    },
  });
}

function incomingPayload(data: SignWaitingRequest["data"]): string {
  return sortedJsonByKeyStringify({
    origin: data.origin,
    signer: data.signer,
    keyType: data.keyType,
    keyInsensitive: data.keyInsensitive,
    pubKey: Array.from(data.pubKey),
    mode: data.mode,
    eip712: data.eip712,
    payload: fullPayload(data.signDocWrapper),
  });
}

/** Readonly metadata lookup. Payload identity is never canonicalized. */
export function resolveRequestedChain<T extends RequestedChainCandidate>(
  chains: readonly T[],
  requestedChainId: string
): T {
  if (typeof requestedChainId !== "string" || !requestedChainId.trim())
    throw new Error("invalid_chain_id");
  const exact = chains.filter((chain) => chain.chainId === requestedChainId);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1 || requestedChainId.startsWith("cardano-"))
    throw new Error("unknown_chain");
  const identifier = ChainIdHelper.parse(requestedChainId).identifier;
  const matches = chains.filter(
    (chain) =>
      !chain.features?.includes("cardano") &&
      !chain.chainId.startsWith("cardano-") &&
      ChainIdHelper.parse(chain.chainId).identifier === identifier
  );
  if (matches.length !== 1) throw new Error("unknown_chain");
  return matches[0];
}

export function assertRequestedChainIdentity(expected: string, actual: string) {
  if (!expected || expected !== actual) throw new Error("chain_changed");
}

/**
 * Captures the displayed request once: interaction id + requested chain
 * identity + displayed payload identity (+ origin/signer/isInternal for the
 * UI). Cardano generic signing is rejected (currentness contract).
 */
export function prepareSignRequest<T extends RequestedChainCandidate>(
  chains: readonly T[],
  waiting: SignWaitingRequest | undefined
): CapturedSignRequest {
  if (!waiting?.id) throw new Error("missing_request");
  const requestedChainId = waiting.data.chainId;
  const chainInfo = resolveRequestedChain(chains, requestedChainId);
  if (
    chainInfo.features?.includes("cardano") ||
    chainInfo.chainId.startsWith("cardano-")
  )
    throw new Error("unsupported_signing_capability");
  if (!waiting.data.signDocWrapper.isADR36SignDoc)
    assertRequestedChainIdentity(
      requestedChainId,
      waiting.data.signDocWrapper.chainId
    );
  return {
    id: waiting.id,
    requestedChainId,
    origin: waiting.data.origin,
    signer: waiting.data.signer,
    isInternal: waiting.isInternal,
    payloadMode: waiting.data.mode,
    isADR36: waiting.data.signDocWrapper.isADR36SignDoc,
    keyType: waiting.data.keyType,
    isTypedData: waiting.data.eip712 != null,
    incomingPayload: incomingPayload(waiting.data),
    immutablePayload: immutablePayload(waiting.data.signDocWrapper),
  };
}

/** Currentness re-check over the captured request (id + chain identity). */
export function assertSignRequestCurrent(
  expected: CapturedSignRequest,
  waiting: SignWaitingRequest | undefined
) {
  if (!waiting || waiting.id !== expected.id)
    throw new Error("interaction_replaced");
  assertRequestedChainIdentity(expected.requestedChainId, waiting.data.chainId);
  if (!waiting.data.signDocWrapper.isADR36SignDoc)
    assertRequestedChainIdentity(
      expected.requestedChainId,
      waiting.data.signDocWrapper.chainId
    );
  if (
    waiting.isInternal !== expected.isInternal ||
    incomingPayload(waiting.data) !== expected.incomingPayload
  )
    throw new Error("payload_changed");
}

/**
 * Displayed-payload binding: the wrapper leaving the UI must still be the
 * payload the user saw. The message body, signer/account information and
 * fee delegation must match, while supported gas/fee/memo edits may differ.
 */
export function assertDisplayedSignPayload(
  request: CapturedSignRequest,
  wrapper: SignDocWrapper | undefined
) {
  if (!wrapper) throw new Error("missing_payload");
  if (wrapper.isADR36SignDoc !== request.isADR36)
    throw new Error("payload_changed");
  if (wrapper.mode !== request.payloadMode) throw new Error("payload_changed");
  if (!wrapper.isADR36SignDoc)
    assertRequestedChainIdentity(request.requestedChainId, wrapper.chainId);
  if (immutablePayload(wrapper) !== request.immutablePayload)
    throw new Error("payload_changed");
}

/**
 * Captures the requested owner over the keyRingStore projection
 * (unlocked status + selectedKeyInfo identity). The mobx reaction fence marks
 * invalidation synchronously so a lock/unlock/switch batched around this
 * approval cannot revive the captured owner.
 */
export function captureRequestedOwner(store: RequestedOwner): {
  (): void;
  observe: () => () => void;
} {
  const key = store.selectedKeyInfo;
  let valid = !!key && store.status === "unlocked";
  const check = () => {
    valid =
      valid &&
      store.status === "unlocked" &&
      store.selectedKeyInfo === key &&
      store.selectedKeyInfo?.id === key?.id;
  };
  const validate = () => {
    check();
    if (!valid) throw new Error("wallet_changed");
  };
  validate.observe = () =>
    reaction(() => [store.status, store.selectedKeyInfo], check);
  return validate;
}

/** No-op afterFn (avoids empty-arrow lint noise in production calls). */
const ignoreProceedNext = (_proceedNext: boolean): undefined => undefined;

/**
 * The single production approve entry for the sign modal. Everything (id,
 * owner, chain, payload) is bound through `validate`, which the
 * store re-runs after its own id/chain currentness checks and before the
 * ApproveInteractionV2Msg is sent; the store keeps the obsolete-token guard
 * behind approveWithProceedNextV2.
 */
export async function approveCapturedSignRequest(
  store: SignInteractionStoreLike,
  request: CapturedSignRequest,
  newSignDocWrapper: SignDocWrapper,
  validateOwner: () => void,
  afterFn: (proceedNext: boolean) => void | Promise<void> = ignoreProceedNext,
  signLedger?: (
    wrapper: SignDocWrapper,
    key: Pick<SignWaitingRequest["data"], "pubKey" | "keyInsensitive">,
    validate: () => void
  ) => Promise<Uint8Array>
): Promise<void> {
  const approvedPayload = fullPayload(newSignDocWrapper);
  const validate = () => {
    validateOwner();
    assertSignRequestCurrent(request, store.waitingData);
    assertDisplayedSignPayload(request, newSignDocWrapper);
    if (fullPayload(newSignDocWrapper) !== approvedPayload)
      throw new Error("payload_changed");
  };
  let signature: Uint8Array | undefined;
  const waiting = store.waitingData;
  if (request.isTypedData) {
    validate();
    await store.rejectWithProceedNext(request.id, afterFn);
    throw new Error("This mobile wallet cannot sign Cosmos EIP-712 requests");
  }
  if (request.keyType === "ledger") {
    validate();
    if (!waiting || !signLedger) throw new Error("Ledger signer unavailable");
    signature = await signLedger(newSignDocWrapper, waiting.data, validate);
    validate();
    if (signature.length !== 64) throw new Error("Invalid Ledger signature");
  }
  await store.approveWithProceedNext(
    request.id,
    newSignDocWrapper,
    signature,
    afterFn,
    { validate }
  );
}

/**
 * Captured-id-bound reject for the modal close/unmount paths: only the exact
 * interaction this modal displayed is rejected, and only while it is still
 * current (never a replacement that appeared meanwhile).
 */
export async function rejectCapturedSignRequest(
  store: Pick<
    SignInteractionStoreLike,
    "waitingData" | "rejectWithProceedNext"
  >,
  request: CapturedSignRequest,
  validateOwner?: () => void
): Promise<boolean> {
  try {
    if (validateOwner) validateOwner();
    assertSignRequestCurrent(request, store.waitingData);
  } catch {
    return false;
  }
  await store.rejectWithProceedNext(request.id, ignoreProceedNext);
  return true;
}

/**
 * Provider close binding: the close of the SignModal rejects only the
 * interaction the provider is currently displaying (the id rendered when the
 * close handler was created). A replacement waiting under a new id is left
 * untouched, and no unrelated sign request is rejected (no unguarded
 * rejectAll).
 */
export async function rejectDisplayedSignRequest(
  store: Pick<
    SignInteractionStoreLike,
    "waitingData" | "rejectWithProceedNext"
  >,
  displayedId: string | undefined
): Promise<boolean> {
  if (displayedId === undefined) return false;
  if (store.waitingData?.id !== displayedId) return false;
  await store.rejectWithProceedNext(displayedId, ignoreProceedNext);
  return true;
}
