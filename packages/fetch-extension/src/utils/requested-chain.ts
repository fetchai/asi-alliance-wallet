import { reaction } from "mobx";
import { ChainIdHelper } from "@keplr-wallet/cosmos";

/** Readonly metadata lookup. Payload identity is never canonicalized. */
export function resolveRequestedChain<
  T extends { readonly chainId: string; readonly features?: readonly string[] }
>(chains: readonly T[], requestedChainId: string): T {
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

export type RequestedOwner = {
  readonly selectedKeyInfo?: { readonly id: string; readonly type: string };
  readonly status: string;
};
/**
 * Owner identity background confirmed when it created the request
 * (vault id + key type). The sign UI binds to this identity, never to
 * whatever wallet happens to be selected once the window hydrates.
 */
export type RequestedOwnerBinding = {
  readonly keyId: string;
  readonly keyType: string;
};
/** Keyring projection has not loaded yet: pending, not a revoked owner. */
export const KEYRING_NOT_READY = "keyring_not_ready";
/** Identity of the request a window rendered. */
export type RenderedRequestRef = {
  readonly id: string;
  readonly type: string;
  readonly chainId: string;
};
/**
 * Reject target for a window: only the request it rendered — same id, type and
 * chain. A handler left over from an older render compares its own rendered
 * request with the live one and returns undefined for a replacement, so the
 * successor is never rejected by the window that rendered its predecessor.
 * Once the successor is rendered, rejecting it is the ordinary path.
 */
export function rejectTargetForRenderedRequest(
  rendered: RenderedRequestRef | undefined,
  current: RenderedRequestRef | undefined
): string | undefined {
  if (!rendered || !current) return undefined;
  if (
    rendered.id !== current.id ||
    rendered.type !== current.type ||
    rendered.chainId !== current.chainId
  )
    return undefined;
  return rendered.id;
}
export function captureRequestedOwner(
  store: RequestedOwner,
  binding?: RequestedOwnerBinding
) {
  if (!binding) {
    // Mount-time capture is kept for the EVM sign page, which is outside the
    // requested-chain binding scope.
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
  // Hydration is not an owner change. While the projection is "not-loaded"
  // the request is pending: neither approvable nor terminally revoked.
  let ready = store.status !== "not-loaded";
  const matches = () =>
    store.status === "unlocked" &&
    store.selectedKeyInfo?.id === binding.keyId &&
    store.selectedKeyInfo?.type === binding.keyType;
  // Once loaded, the request stays bound to the owner/session confirmed by
  // background for it. A wallet selected only after loading never re-binds,
  // and lock/unlock, wallet switch/return or refresh cannot revive it.
  let valid = ready && matches();
  const check = () => {
    if (!ready) {
      ready = store.status !== "not-loaded";
      if (ready) valid = matches();
      return;
    }
    valid = valid && matches();
  };
  const validate = () => {
    check();
    if (!ready) throw new Error(KEYRING_NOT_READY);
    if (!valid) throw new Error("wallet_changed");
  };
  // A local non-revival fence over the existing public projection. Observe
  // synchronously so a lock/unlock batched by React cannot revive this request.
  validate.observe = () =>
    reaction(() => [store.status, store.selectedKeyInfo], check);
  return validate;
}
