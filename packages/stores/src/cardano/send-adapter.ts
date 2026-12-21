import type { AppCurrency } from "@keplr-wallet/types";
import { DenomHelper } from "@keplr-wallet/common";
import {
  cardanoMalformedMinimumPayloadError,
  formatCardanoMinimumViolationMessage,
  mapCardanoMinimumViolation,
} from "@keplr-wallet/cardano/build/utils/send-minimum-violation";
import type { MakeTxResponse } from "../account/types";
import { MessageRequester, BACKGROUND_PORT } from "@keplr-wallet/router";
import {
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
  GetCardanoTxHistoryMsg,
} from "@keplr-wallet/background/build/cardano/messages";
import type {
  CardanoAssetAmount,
  BuildSendAdaTxDraftResult,
  SendAdaApproval,
  SendAdaDraft,
  SendAdaReceipt,
  TransactionOwner,
} from "@keplr-wallet/background/build/cardano/transaction-types";
import type { KeplrSignOptions } from "@keplr-wallet/types";
const CARDANO_NATIVE_TOKEN_TYPE = "cardanonative";

type CardanoSignOptions = KeplrSignOptions & {
  cardano?: {
    spendingPassword?: string;
  };
};

export function displayAmountToBaseUnits(
  amount: string,
  decimals: number
): string {
  if (!Number.isSafeInteger(decimals) || decimals < 0)
    throw new Error("Invalid currency decimals");
  const normalized = amount.trim();
  if (!normalized) {
    throw new Error("Amount is empty");
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    throw new Error("Invalid amount format");
  }

  const [wholePart, fractionPartRaw = ""] = normalized.split(".");
  if (fractionPartRaw.length > decimals)
    throw new Error("Amount exceeds currency precision");
  const truncatedFraction = fractionPartRaw;
  const paddedFraction = truncatedFraction.padEnd(decimals, "0");
  const units = `${wholePart}${paddedFraction}`.replace(/^0+(?=\d)/, "");
  return units || "0";
}

function getCardanoSpendingPassword(
  signOptions?: KeplrSignOptions
): string | undefined {
  return (signOptions as CardanoSignOptions | undefined)?.cardano
    ?.spendingPassword;
}

function sameOwner(left: TransactionOwner, right: TransactionOwner): boolean {
  return (
    !!left &&
    !!right &&
    left.vaultId === right.vaultId &&
    left.accountIndex === right.accountIndex &&
    left.fullChainId === right.fullChainId
  );
}

/** Typed canonical minimum fields, never recovered from rounded UI text. */
export class CardanoMinimumOutputError extends Error {
  constructor(message: string, public readonly minimumOutputLovelace: string) {
    super(message);
    this.name = "CardanoMinimumOutputError";
  }
}

/** A status-only recovery has no public operation id; never invent one from a draft id. */
export type CardanoSendConfirmation = Pick<
  SendAdaReceipt,
  "txId" | "owner" | "status"
> & {
  operationId?: string;
  recoveredFromHistory?: boolean;
};

/**
 * Cardano transaction adapter that implements the unified Tx handle interface.
 * Supports both ADA-only and multi-asset (native token) transactions.
 */
export class CardanoSendAdapter {
  constructor(
    private readonly messageRequester: MessageRequester,
    private readonly chainId: string
  ) {}

  private readonly drafts = new Set<SendAdaDraft>();
  private readonly confirmations = new Map<
    SendAdaDraft,
    Promise<CardanoSendConfirmation>
  >();

  /** Captures one background-built transaction for display, without signing. */
  async prepare(
    amount: string,
    currency: AppCurrency,
    recipient: string,
    memo?: string
  ): Promise<SendAdaDraft> {
    const denom = new DenomHelper(currency.coinMinimalDenom);
    if (denom.type !== "native" && denom.type !== CARDANO_NATIVE_TOKEN_TYPE)
      throw new Error("Unsupported Cardano currency");
    const units = displayAmountToBaseUnits(amount, currency.coinDecimals);
    if (BigInt(units) <= BigInt(0)) throw new Error("Amount must be positive");
    const result = await this.messageRequester.sendMessage(
      BACKGROUND_PORT,
      new BuildSendAdaTxDraftMsg(
        recipient.trim(),
        denom.type === "native" ? units : "0",
        memo,
        this.chainId,
        denom.type === CARDANO_NATIVE_TOKEN_TYPE
          ? [{ assetId: denom.contractAddress, amount: units }]
          : undefined
      )
    );
    if (result.kind === "minimum_violation") {
      const violation = mapCardanoMinimumViolation(result);
      if (!violation)
        throw cardanoMalformedMinimumPayloadError(
          "Failed to build transaction"
        );
      throw new CardanoMinimumOutputError(
        formatCardanoMinimumViolationMessage({
          violation,
          cardanoDenom: "ADA",
          nativeAdaCoinDecimals: 6,
        }),
        violation.minimumOutputLovelace
      );
    }
    if (result.kind !== "draft" || result.owner.fullChainId !== this.chainId)
      throw new Error("Unexpected Cardano draft response");
    const draft = JSON.parse(JSON.stringify(result)) as SendAdaDraft;
    draft.summary.assets?.forEach(Object.freeze);
    if (draft.summary.assets) Object.freeze(draft.summary.assets);
    Object.freeze(draft.summary);
    Object.freeze(draft.owner);
    Object.freeze(draft);
    this.drafts.add(draft);
    return draft;
  }

  /** Confirm only the exact object returned by prepare; never rebuild after review. */
  confirm(
    draft: SendAdaDraft,
    password: string
  ): Promise<CardanoSendConfirmation> {
    const existing = this.confirmations.get(draft);
    if (existing) return existing;
    if (!this.drafts.has(draft) || !password)
      return Promise.reject(
        new Error("Cardano draft or spending password required")
      );
    const confirmation = this.confirmPrepared(draft, password);
    this.confirmations.set(draft, confirmation);
    return confirmation;
  }
  private async confirmPrepared(
    draft: SendAdaDraft,
    password: string
  ): Promise<CardanoSendConfirmation> {
    let confirmationRequested = false;
    try {
      const approval = await this.messageRequester.sendMessage(
        BACKGROUND_PORT,
        new RequestSendAdaTxDraftApprovalMsg(draft.draftId, this.chainId)
      );
      if (
        !this.drafts.has(draft) ||
        approval.draftId !== draft.draftId ||
        approval.summaryHash !== draft.summaryHash ||
        approval.payloadHash !== draft.payloadHash ||
        approval.bodyHash !== draft.bodyHash ||
        !sameOwner(approval.owner, draft.owner)
      )
        throw new Error("Cardano approval response mismatch");
      confirmationRequested = true;
      const receipt = await this.messageRequester.sendMessage(
        BACKGROUND_PORT,
        new ConfirmSendAdaTxDraftMsg(
          approval.approvalId,
          draft.summaryHash,
          draft.payloadHash,
          password,
          this.chainId
        )
      );
      if (
        !sameOwner(receipt.owner, draft.owner) ||
        receipt.txId !== draft.bodyHash ||
        (receipt.status !== "accepted" && receipt.status !== "unknown")
      )
        throw new Error("Cardano submission outcome unknown or owner mismatch");
      this.drafts.delete(draft);
      return receipt;
    } catch (error) {
      // A dispatched SDK call can lose its response after the coordinator journals it.
      // Recover only an exact captured transaction from the authoritative read route.
      if (confirmationRequested && this.drafts.has(draft)) {
        try {
          const history = await this.messageRequester.sendMessage(
            BACKGROUND_PORT,
            new GetCardanoTxHistoryMsg(this.chainId)
          );
          const recorded = history?.items.find(
            (item) => item.id === draft.bodyHash
          );
          if (
            this.drafts.has(draft) &&
            sameOwner(history?.owner, draft.owner) &&
            recorded &&
            ["pending_unknown", "unknown", "accepted", "confirmed"].includes(
              recorded.receiptStatus || ""
            )
          ) {
            this.drafts.delete(draft);
            return {
              txId: draft.bodyHash,
              owner: { ...draft.owner },
              status: "unknown",
              recoveredFromHistory: true,
            };
          }
        } catch {
          // A failed status read cannot authorize a retry or replace the primary error.
        }
      }
      await this.discard(draft);
      throw error;
    }
  }
  async discard(draft: SendAdaDraft): Promise<void> {
    this.drafts.delete(draft);
    try {
      await this.messageRequester.sendMessage(
        BACKGROUND_PORT,
        new DiscardSendAdaTxDraftMsg(draft.draftId, this.chainId)
      );
    } catch {
      /* Background expiry/revocation also discards stale drafts. */
    }
  }

  /**
   * Creates transaction handle for Cardano ADA or native token transfers.
   */
  makeSendTokenTx(
    amount: string,
    currency: AppCurrency,
    recipient: string
  ): MakeTxResponse | undefined {
    const denomHelper = new DenomHelper(currency.coinMinimalDenom);

    const isNativeAda = denomHelper.type === "native";
    const isCardanoToken = denomHelper.type === CARDANO_NATIVE_TOKEN_TYPE;

    if (!isNativeAda && !isCardanoToken) {
      return undefined;
    }

    const normalizedRecipient = recipient.trim();

    // Convert display amount to base units
    const actualAmount = displayAmountToBaseUnits(
      amount,
      currency.coinDecimals
    );

    // Build assets array for native token sends
    let assets: CardanoAssetAmount[] | undefined;
    let lovelaceAmount = actualAmount;
    if (isCardanoToken) {
      const assetId = denomHelper.contractAddress;
      assets = [{ assetId, amount: actualAmount }];
      // ADA amount is "0" -- minAda will be auto-calculated by the SDK
      lovelaceAmount = "0";
    }

    const throwFromMinimumViolationDraft = (params: {
      minimumOutputLovelace: string;
      coinMissingLovelace?: string;
    }): never => {
      const violation = mapCardanoMinimumViolation({
        minimumOutputLovelace: params.minimumOutputLovelace,
        coinMissingLovelace: params.coinMissingLovelace,
      });
      if (!violation) {
        throw cardanoMalformedMinimumPayloadError(
          "Failed to build transaction"
        );
      }
      throw new Error(
        formatCardanoMinimumViolationMessage({
          violation,
          cardanoDenom: currency.coinDenom,
          nativeAdaCoinDecimals: currency.coinDecimals,
        })
      );
    };
    const safeDiscardDraft = async (draftId?: string) => {
      if (!draftId) return;
      try {
        await this.messageRequester.sendMessage(
          BACKGROUND_PORT,
          new DiscardSendAdaTxDraftMsg(draftId, this.chainId)
        );
      } catch {
        // Ignore cleanup errors.
      }
    };

    // Shared send logic: build message, broadcast, fire events
    const executeSend = async (
      _memo?: string,
      _signOptions?: KeplrSignOptions,
      onTxEvents?: any
    ) => {
      if (!normalizedRecipient) {
        throw new Error("Recipient address is required");
      }

      let draftId: string | undefined;
      try {
        const draftResult = (await this.messageRequester.sendMessage(
          BACKGROUND_PORT,
          new BuildSendAdaTxDraftMsg(
            normalizedRecipient,
            lovelaceAmount,
            _memo,
            this.chainId,
            assets
          )
        )) as BuildSendAdaTxDraftResult;
        if (draftResult.kind === "minimum_violation") {
          throwFromMinimumViolationDraft({
            minimumOutputLovelace: draftResult.minimumOutputLovelace,
            coinMissingLovelace: draftResult.coinMissingLovelace,
          });
        }
        if (draftResult.kind !== "draft") {
          throw new Error("Unexpected Cardano draft build response");
        }
        draftId = draftResult.draftId;

        const capturedOwner = { ...draftResult.owner };
        const approval = (await this.messageRequester.sendMessage(
          BACKGROUND_PORT,
          new RequestSendAdaTxDraftApprovalMsg(draftId, this.chainId)
        )) as SendAdaApproval;
        if (
          approval.draftId !== draftId ||
          approval.summaryHash !== draftResult.summaryHash ||
          approval.payloadHash !== draftResult.payloadHash ||
          approval.bodyHash !== draftResult.bodyHash ||
          !sameOwner(approval.owner, capturedOwner)
        )
          throw new Error("Cardano approval response mismatch");
        const spendingPassword = getCardanoSpendingPassword(_signOptions);
        if (!spendingPassword)
          throw new Error("Cardano spending password required");
        const receipt = (await this.messageRequester.sendMessage(
          BACKGROUND_PORT,
          new ConfirmSendAdaTxDraftMsg(
            approval.approvalId,
            approval.summaryHash,
            approval.payloadHash,
            spendingPassword,
            this.chainId
          )
        )) as SendAdaReceipt;
        if (
          !sameOwner(receipt.owner, capturedOwner) ||
          receipt.txId !== draftResult.bodyHash ||
          receipt.status !== "accepted"
        )
          throw new Error(
            "Cardano submission outcome unknown or owner mismatch"
          );
        const txHash = receipt.txId;

        if (onTxEvents?.onBroadcasted) {
          onTxEvents.onBroadcasted(Buffer.from(txHash));
        }
        if (onTxEvents?.onFulfill) {
          onTxEvents.onFulfill({ txHash });
        }
      } catch (error) {
        await safeDiscardDraft(draftId);
        if (onTxEvents?.onBroadcastFailed) {
          onTxEvents.onBroadcastFailed(error);
        }
        throw error;
      }
    };

    return {
      msgs: async () => ({ aminoMsgs: [], protoMsgs: [] }),
      simulate: async () => {
        if (!normalizedRecipient) {
          throw new Error("Recipient address is required");
        }
        const draftResult = (await this.messageRequester.sendMessage(
          BACKGROUND_PORT,
          new BuildSendAdaTxDraftMsg(
            normalizedRecipient,
            lovelaceAmount,
            undefined,
            this.chainId,
            assets
          )
        )) as BuildSendAdaTxDraftResult;
        if (draftResult.kind === "minimum_violation") {
          throwFromMinimumViolationDraft({
            minimumOutputLovelace: draftResult.minimumOutputLovelace,
            coinMissingLovelace: draftResult.coinMissingLovelace,
          });
        }
        if (draftResult.kind !== "draft") {
          throw new Error("Unexpected Cardano draft build response");
        }
        await safeDiscardDraft(draftResult.draftId);
        return { gasUsed: parseInt(draftResult.summary.fee, 10) };
      },
      send: async (
        _fee: any,
        _memo?: string,
        _signOptions?: KeplrSignOptions,
        onTxEvents?: any
      ) => {
        await executeSend(_memo, _signOptions, onTxEvents);
      },
      simulateAndSend: async (
        _feeOptions: any,
        _memo?: string,
        _signOptions?: KeplrSignOptions,
        onTxEvents?: any
      ) => {
        await executeSend(_memo, _signOptions, onTxEvents);
      },
      sendWithGasPrice: async (
        _gasInfo: any,
        _memo?: string,
        _signOptions?: KeplrSignOptions,
        onTxEvents?: any
      ) => {
        await executeSend(_memo, _signOptions, onTxEvents);
      },
    };
  }
}
