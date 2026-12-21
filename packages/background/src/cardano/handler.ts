import { isBlockfrostRateLimitError } from "@keplr-wallet/cardano";
import { encodeCardanoSendError } from "./blockfrost-limit-presentation";
import { Handler, Router } from "@keplr-wallet/router";
import {
  GetCardanoTxHistoryMsg,
  LoadMoreCardanoTxHistoryMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoSyncStatusMsg,
  GetCardanoProviderStatusMsg,
  GetCardanoFinancialSnapshotMsg,
  GetBlockfrostCredentialsMsg,
  SetBlockfrostCredentialsMsg,
  ClearBlockfrostCredentialsMsg,
  IsCardanoReadyMsg,
  ConfirmSendAdaTxDraftMsg,
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  DiscardSendAdaTxDraftMsg,
} from "./messages";
import { CardanoService } from "./service";
import {
  CARDANO_MESSAGE_CLASSES,
  CardanoMessageRegistration,
  registerCardanoMessages,
} from "./register-messages";

export function getCardanoHandler(service: CardanoService): Handler {
  const registrations: readonly CardanoMessageRegistration[] = [
    {
      messageClasses: [GetCardanoTxHistoryMsg, GetCardanoSyncStatusMsg],
      handle: (message) => {
        const msg = message as GetCardanoTxHistoryMsg;
        return service.getTxHistory(msg.chainId, msg.visible);
      },
    },
    {
      messageClasses: [LoadMoreCardanoTxHistoryMsg],
      handle: (message) =>
        service.loadMoreTxHistory(
          (message as LoadMoreCardanoTxHistoryMsg).chainId,
          (message as LoadMoreCardanoTxHistoryMsg).visible
        ),
    },
    {
      messageClasses: [GetCardanoTrackedTxStatusMsg],
      handle: (message) => {
        const msg = message as GetCardanoTrackedTxStatusMsg;
        return service.getTrackedTxStatus(msg.chainId, msg.txId);
      },
    },
    {
      messageClasses: [GetCardanoFinancialSnapshotMsg],
      handle: (message) =>
        service.getFinancialSnapshot(
          (message as GetCardanoFinancialSnapshotMsg).chainId
        ),
    },
    {
      messageClasses: [GetCardanoProviderStatusMsg],
      handle: (message) =>
        service.getProviderStatus(
          (message as GetCardanoProviderStatusMsg).chainId
        ),
    },
    {
      messageClasses: [GetBlockfrostCredentialsMsg],
      handle: (message) => {
        const msg = message as GetBlockfrostCredentialsMsg;
        return service.credentials.get(msg.chainId, msg.network);
      },
    },
    {
      messageClasses: [SetBlockfrostCredentialsMsg],
      handle: (message) =>
        service.credentials.set(message as SetBlockfrostCredentialsMsg),
    },
    {
      messageClasses: [ClearBlockfrostCredentialsMsg],
      handle: (message) =>
        service.credentials.clear(message as ClearBlockfrostCredentialsMsg),
    },
    {
      messageClasses: [IsCardanoReadyMsg],
      handle: () => service.isReady(),
    },
    {
      messageClasses: [BuildSendAdaTxDraftMsg],
      handle: (message) => {
        const msg = message as BuildSendAdaTxDraftMsg;
        return service
          .buildSendAdaTxDraft({
            to: msg.to,
            amount: msg.amount,
            memo: msg.memo,
            chainId: msg.chainId,
            assets: msg.assets,
          })
          .catch((error) => {
            let presentation;
            try {
              presentation = service.getLimitPresentation(
                msg.chainId,
                isBlockfrostRateLimitError(error)
              );
            } catch {
              /* no secret fallback */
            }
            const encoded = encodeCardanoSendError(error, presentation);
            if (encoded) throw new Error(encoded);
            throw error;
          });
      },
    },
    {
      messageClasses: [RequestSendAdaTxDraftApprovalMsg],
      handle: (message) => {
        const msg = message as RequestSendAdaTxDraftApprovalMsg;
        return service.requestSendAdaTxDraftApproval(msg.draftId, msg.chainId);
      },
    },
    {
      messageClasses: [ConfirmSendAdaTxDraftMsg],
      handle: (message) => {
        const msg = message as ConfirmSendAdaTxDraftMsg;
        return service.confirmSendAdaTxDraft(msg).catch((error) => {
          let presentation;
          try {
            presentation = service.getLimitPresentation(
              msg.chainId,
              isBlockfrostRateLimitError(error)
            );
          } catch {
            /* revoked owner has no presentation */
          }
          const encoded = encodeCardanoSendError(error, presentation);
          if (encoded) throw new Error(encoded);
          throw error;
        });
      },
    },
    {
      messageClasses: [DiscardSendAdaTxDraftMsg],
      handle: (message) => {
        const msg = message as DiscardSendAdaTxDraftMsg;
        return service.discardSendAdaTxDraft(msg.draftId, msg.chainId);
      },
    },
  ];
  return registerCardanoMessages(registrations);
}
export function initCardano(router: Router, service: CardanoService): void {
  for (const messageClass of CARDANO_MESSAGE_CLASSES)
    router.registerMessage(messageClass);
  router.addHandler("cardano", getCardanoHandler(service));
}
