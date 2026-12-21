import {
  assertRequestedChainIdentity,
  resolveRequestedChain,
} from "../../utils/requested-chain";

export type RequestedSign = {
  readonly id: string;
  readonly data: {
    readonly chainId: string;
    readonly signDocWrapper?: {
      readonly isADR36SignDoc: boolean;
      readonly chainId: string;
    };
  };
};
export function prepareSignRequest<
  T extends { readonly chainId: string; readonly features?: readonly string[] }
>(chains: readonly T[], waiting: RequestedSign | undefined) {
  if (!waiting?.id) throw new Error("missing_request");
  const requestedChainId = waiting.data.chainId;
  const chainInfo = resolveRequestedChain(chains, requestedChainId);
  if (
    chainInfo.features?.includes("cardano") ||
    chainInfo.chainId.startsWith("cardano-")
  )
    throw new Error("unsupported_signing_capability");
  if (
    waiting.data.signDocWrapper &&
    !waiting.data.signDocWrapper.isADR36SignDoc
  )
    assertRequestedChainIdentity(
      requestedChainId,
      waiting.data.signDocWrapper.chainId
    );
  return { id: waiting.id, requestedChainId, chainInfo } as const;
}
export function assertSignRequestCurrent(
  expected: { readonly id: string; readonly requestedChainId: string },
  waiting: RequestedSign | undefined
) {
  if (!waiting || waiting.id !== expected.id)
    throw new Error("interaction_replaced");
  assertRequestedChainIdentity(expected.requestedChainId, waiting.data.chainId);
  if (
    waiting.data.signDocWrapper &&
    !waiting.data.signDocWrapper.isADR36SignDoc
  )
    assertRequestedChainIdentity(
      expected.requestedChainId,
      waiting.data.signDocWrapper.chainId
    );
}
