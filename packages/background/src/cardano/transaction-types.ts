import type { CardanoRuntimeOwner } from "./runtime-supervisor";

export type CardanoAssetAmount = { assetId: string; amount: string };
export type SendAdaRequest = {
  to: string;
  amount: string;
  memo?: string;
  chainId: string;
  assets?: CardanoAssetAmount[];
};
export type SendAdaSummary = SendAdaRequest & {
  fee: string;
  total: string;
  minAdaForTokens: string;
  networkId: string;
  selectedAccountAddress: string;
};
export type TransactionOwner = Pick<
  CardanoRuntimeOwner,
  "vaultId" | "accountIndex" | "fullChainId"
>;
export type SendAdaDraft = {
  kind: "draft";
  draftId: string;
  createdAt: number;
  expiresAt: number;
  bodyHash: string;
  payloadHash: string;
  summaryHash: string;
  summary: SendAdaSummary;
  owner: TransactionOwner;
};
export type BuildSendAdaTxDraftResult =
  | SendAdaDraft
  | {
      kind: "minimum_violation";
      minimumOutputLovelace: string;
      coinMissingLovelace: string;
    };
export type SendAdaApproval = Omit<SendAdaDraft, "kind"> & {
  approvalId: string;
};

export type ConfirmSendAdaRequest = {
  approvalId: string;
  expectedSummaryHash: string;
  expectedPayloadHash: string;
  password: string;
  chainId: string;
};
export type SendAdaReceipt = {
  operationId: string;
  txId: string;
  owner: TransactionOwner;
  status: "accepted" | "unknown";
};
