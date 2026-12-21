import type { CardanoNetwork } from "@keplr-wallet/cardano";
import { Message } from "@keplr-wallet/router";
export class IsCardanoReadyMsg extends Message<boolean> {
  static type(): string {
    return "cardano-is-ready";
  }
  validateBasic(): void {}
  override approveExternal(): boolean {
    return false;
  }
  route(): string {
    return "cardano";
  }
  type(): string {
    return IsCardanoReadyMsg.type();
  }
}

import type {
  CardanoAssetAmount,
  BuildSendAdaTxDraftResult,
  SendAdaApproval,
  SendAdaReceipt,
} from "./transaction-types";
export type { CardanoAssetAmount } from "./transaction-types";

abstract class InternalCardanoTransactionMsg<T> extends Message<T> {
  override approveExternal(): boolean {
    return false;
  }
  route(): string {
    return "cardano";
  }
}
const validateChain = (chainId: string): void => {
  if (typeof chainId !== "string" || !chainId)
    throw new Error("Cardano chainId required");
};
const validateDraft = (draftId: string): void => {
  if (typeof draftId !== "string" || !/^[a-f0-9]{32}$/.test(draftId))
    throw new Error("Invalid Cardano draftId");
};
export class BuildSendAdaTxDraftMsg extends InternalCardanoTransactionMsg<BuildSendAdaTxDraftResult> {
  constructor(
    public readonly to: string,
    public readonly amount: string,
    public readonly memo: string | undefined,
    public readonly chainId: string,
    public readonly assets?: CardanoAssetAmount[]
  ) {
    super();
  }
  static type(): string {
    return "cardano-build-send-ada-tx-draft";
  }
  type(): string {
    return BuildSendAdaTxDraftMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    if (typeof this.to !== "string" || !this.to)
      throw new Error("Cardano recipient required");
    if (typeof this.amount !== "string" || !/^\d+$/.test(this.amount))
      throw new Error("Invalid Cardano amount");
    if (this.memo !== undefined && typeof this.memo !== "string")
      throw new Error("Invalid Cardano memo");
    if (
      this.assets !== undefined &&
      (!Array.isArray(this.assets) ||
        this.assets.some(
          (a) =>
            !a ||
            typeof a.assetId !== "string" ||
            !a.assetId ||
            typeof a.amount !== "string" ||
            !/^\d+$/.test(a.amount)
        ))
    )
      throw new Error("Invalid Cardano assets");
  }
}
export class RequestSendAdaTxDraftApprovalMsg extends InternalCardanoTransactionMsg<SendAdaApproval> {
  constructor(
    public readonly draftId: string,
    public readonly chainId: string
  ) {
    super();
  }
  static type(): string {
    return "cardano-request-send-ada-tx-draft-approval";
  }
  type(): string {
    return RequestSendAdaTxDraftApprovalMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    validateDraft(this.draftId);
  }
}
export class DiscardSendAdaTxDraftMsg extends InternalCardanoTransactionMsg<void> {
  constructor(
    public readonly draftId: string,
    public readonly chainId: string
  ) {
    super();
  }
  static type(): string {
    return "cardano-discard-send-ada-tx-draft";
  }
  type(): string {
    return DiscardSendAdaTxDraftMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    validateDraft(this.draftId);
  }
}

export class ConfirmSendAdaTxDraftMsg extends InternalCardanoTransactionMsg<SendAdaReceipt> {
  constructor(
    public readonly approvalId: string,
    public readonly expectedSummaryHash: string,
    public readonly expectedPayloadHash: string,
    public readonly password: string,
    public readonly chainId: string
  ) {
    super();
  }
  static type(): string {
    return "cardano-confirm-send-ada-tx-draft";
  }
  type(): string {
    return ConfirmSendAdaTxDraftMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    validateDraft(this.approvalId);
    if (
      ![this.expectedSummaryHash, this.expectedPayloadHash].every(
        (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)
      ) ||
      typeof this.password !== "string" ||
      !this.password
    )
      throw new Error("Invalid Cardano approval confirmation");
  }
}

export type GetBlockfrostCredentialsResponse =
  | {
      locked: true;
      hasCustomKey: boolean;
      network: CardanoNetwork;
      chainId: string;
    }
  | {
      locked: false;
      hasCustomKey: boolean;
      network: CardanoNetwork;
      chainId: string;
      useCustomKey: boolean;
      maskedProjectId?: string;
      projectId?: string;
    };

export class GetBlockfrostCredentialsMsg extends Message<GetBlockfrostCredentialsResponse> {
  public static type() {
    return "cardano-get-blockfrost-credentials";
  }

  constructor(
    public readonly chainId: string,
    public readonly network: CardanoNetwork
  ) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("chainId is empty");
    }
    if (
      !["mainnet", "preview", "preprod", "sanchonet"].includes(this.network)
    ) {
      throw new Error("Invalid Cardano network");
    }
  }

  override approveExternal(): boolean {
    return false;
  }

  route(): string {
    return "cardano";
  }

  type(): string {
    return GetBlockfrostCredentialsMsg.type();
  }
}

export class SetBlockfrostCredentialsMsg extends Message<void> {
  public static type() {
    return "cardano-set-blockfrost-credentials";
  }

  constructor(
    public readonly chainId: string,
    public readonly network: CardanoNetwork,
    public readonly useCustomKey: boolean,
    public readonly projectId?: string,
    public readonly allowUnverifiedSave?: boolean
  ) {
    super();
  }

  validateBasic(): void {
    if (
      typeof this.useCustomKey !== "boolean" ||
      (this.projectId !== undefined && typeof this.projectId !== "string") ||
      (this.allowUnverifiedSave !== undefined &&
        typeof this.allowUnverifiedSave !== "boolean")
    )
      throw new Error("Invalid Blockfrost preferences");
    if (!this.chainId) {
      throw new Error("chainId is empty");
    }
    if (
      !["mainnet", "preview", "preprod", "sanchonet"].includes(this.network)
    ) {
      throw new Error("Invalid Cardano network");
    }
  }

  override approveExternal(): boolean {
    return false;
  }

  route(): string {
    return "cardano";
  }

  type(): string {
    return SetBlockfrostCredentialsMsg.type();
  }
}

export class ClearBlockfrostCredentialsMsg extends Message<void> {
  public static type() {
    return "cardano-clear-blockfrost-credentials";
  }

  constructor(
    public readonly chainId: string,
    public readonly network: CardanoNetwork
  ) {
    super();
  }

  validateBasic(): void {
    if (!this.chainId) {
      throw new Error("chainId is empty");
    }
    if (
      !["mainnet", "preview", "preprod", "sanchonet"].includes(this.network)
    ) {
      throw new Error("Invalid Cardano network");
    }
  }

  override approveExternal(): boolean {
    return false;
  }

  route(): string {
    return "cardano";
  }

  type(): string {
    return ClearBlockfrostCredentialsMsg.type();
  }
}

export interface CardanoProviderStatusResponse {
  chainId: string;
  configGeneration: number;
  state:
    | "locked"
    | "not_ready"
    | "ready"
    | "provider_unavailable"
    | "blockfrost_rate_limited";
  configSource: "builtin" | "custom" | "none";
  blockfrostLimit?: import("./blockfrost-limit-presentation").BlockfrostLimitPresentation;
}
export class GetCardanoProviderStatusMsg extends Message<CardanoProviderStatusResponse> {
  constructor(public readonly chainId: string) {
    super();
  }
  static type(): string {
    return "cardano-get-provider-status";
  }
  type(): string {
    return GetCardanoProviderStatusMsg.type();
  }
  route(): string {
    return "cardano";
  }
  override approveExternal(): boolean {
    return false;
  }
  validateBasic(): void {
    validateChain(this.chainId);
  }
}

export type {
  CardanoFinancialSnapshot,
  CardanoFinancialAsset,
  CardanoFinancialOwner,
} from "./financial-read";
export class GetCardanoFinancialSnapshotMsg extends InternalCardanoTransactionMsg<
  import("./financial-read").CardanoFinancialSnapshot
> {
  constructor(public readonly chainId: string) {
    super();
  }
  static type(): string {
    return "cardano-get-financial-snapshot";
  }
  type(): string {
    return GetCardanoFinancialSnapshotMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
  }
}

export interface CardanoTxHistoryAsset {
  assetId: string;
  amount: string;
  direction: "sent" | "received";
  displayName?: string;
  ticker?: string;
  decimals?: number;
  fingerprint?: string;
}
export interface CardanoTxHistoryItem {
  id: string;
  status: "pending" | "confirmed" | "failed" | "unknown";
  direction: "sent" | "received" | "self" | "unknown";
  amount?: string;
  fee?: string;
  timestamp?: number;
  slot?: number;
  assets?: CardanoTxHistoryAsset[];
  isDegraded?: boolean;
  fromAddresses?: string[];
  toAddresses?: string[];
  receiptStatus?:
    | "pending_unknown"
    | "accepted"
    | "unknown"
    | "rejected_before_dispatch"
    | "confirmed";
}
export type CardanoHistoryState =
  | "syncing"
  | "ready_with_data"
  | "empty_valid"
  | "provider_unavailable"
  | "blockfrost_rate_limited"
  | "stale";
export interface CardanoTxHistoryResponse {
  owner: import("./financial-read").CardanoFinancialOwner;
  items: CardanoTxHistoryItem[];
  state: CardanoHistoryState;
  isSettled: boolean;
  mightHaveMore: boolean;
  hasDegradedItems: boolean;
  error?: string;
}
export class GetCardanoTxHistoryMsg extends InternalCardanoTransactionMsg<CardanoTxHistoryResponse> {
  constructor(public readonly chainId: string, public readonly visible = true) {
    super();
  }
  static type(): string {
    return "cardano-get-tx-history";
  }
  type(): string {
    return GetCardanoTxHistoryMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    if (typeof this.visible !== "boolean")
      throw new Error("Invalid visibility");
  }
}
export class LoadMoreCardanoTxHistoryMsg extends GetCardanoTxHistoryMsg {
  static override type(): string {
    return "cardano-load-more-tx-history";
  }
  override type(): string {
    return LoadMoreCardanoTxHistoryMsg.type();
  }
}
export class GetCardanoTrackedTxStatusMsg extends InternalCardanoTransactionMsg<{
  state: CardanoHistoryState;
  txStatus: "pending" | "confirmed" | "not_found" | "rejected";
}> {
  constructor(public readonly chainId: string, public readonly txId: string) {
    super();
  }
  static type(): string {
    return "cardano-get-tracked-tx-status";
  }
  type(): string {
    return GetCardanoTrackedTxStatusMsg.type();
  }
  validateBasic(): void {
    validateChain(this.chainId);
    if (!/^[a-fA-F0-9]{64}$/.test(this.txId))
      throw new Error("Invalid Cardano transaction id");
  }
}
export class GetCardanoSyncStatusMsg extends GetCardanoTxHistoryMsg {
  static override type(): string {
    return "cardano-get-sync-status";
  }
  override type(): string {
    return GetCardanoSyncStatusMsg.type();
  }
}
