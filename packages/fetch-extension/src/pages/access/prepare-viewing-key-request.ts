import {
  assertRequestedChainIdentity,
  resolveRequestedChain,
} from "../../utils/requested-chain";
export type ViewingRequest = {
  readonly id: string;
  readonly data: {
    readonly chainIds: readonly string[];
    readonly options?: {
      readonly permissionTypeForMessage?: string;
      readonly interactionData?: Record<string, unknown>;
    };
  };
};
export function prepareViewingKeyRequest<
  T extends { readonly chainId: string; readonly features?: readonly string[] }
>(chains: readonly T[], waiting: ViewingRequest | undefined) {
  if (!waiting?.id) throw new Error("missing_request");
  if (waiting.data.options?.permissionTypeForMessage !== "secret20-viewing-key")
    throw new Error("wrong_permission_type");
  if (waiting.data.chainIds.length !== 1)
    throw new Error(
      waiting.data.chainIds.length ? "multi_chain_ids" : "empty_chain_ids"
    );
  const requestedChainId = waiting.data.chainIds[0];
  const chainInfo = resolveRequestedChain(chains, requestedChainId);
  if (chainInfo.features?.includes("cardano"))
    throw new Error("unsupported_permission");
  const contractAddress =
    waiting.data.options.interactionData?.["contractAddress"];
  if (typeof contractAddress !== "string" || !contractAddress.trim())
    throw new Error("invalid_contract_address");
  return {
    id: waiting.id,
    requestedChainId,
    chainInfo,
    contractAddress,
  } as const;
}
export function assertViewingKeyRequestCurrent(
  expected: { readonly id: string; readonly requestedChainId: string },
  waiting: ViewingRequest | undefined
) {
  if (!waiting || waiting.id !== expected.id)
    throw new Error("interaction_replaced");
  if (
    waiting.data.options?.permissionTypeForMessage !== "secret20-viewing-key" ||
    waiting.data.chainIds.length !== 1
  )
    throw new Error("invalid_permission");
  assertRequestedChainIdentity(
    expected.requestedChainId,
    waiting.data.chainIds[0]
  );
}
