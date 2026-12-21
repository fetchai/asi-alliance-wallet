import { Env, Handler, Message } from "@keplr-wallet/router";
import {
  BuildSendAdaTxDraftMsg,
  ClearBlockfrostCredentialsMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
  GetBlockfrostCredentialsMsg,
  GetCardanoFinancialSnapshotMsg,
  GetCardanoProviderStatusMsg,
  GetCardanoSyncStatusMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoTxHistoryMsg,
  IsCardanoReadyMsg,
  LoadMoreCardanoTxHistoryMsg,
  RequestSendAdaTxDraftApprovalMsg,
  SetBlockfrostCredentialsMsg,
} from "./messages";

/**
 * SDK-free Cardano message registrar reused by the default (Node/extension)
 * handler and the Android/iOS native entry. Route and class identity come from
 * ./messages only, never from a service or the Cardano SDK.
 */

export type CardanoMessageClass = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new (...args: any): Message<unknown>;
} & { type(): string };

/**
 * Registration order is dispatch order. The first registration whose class
 * identity matches the incoming message constructor owns the message.
 */
export type CardanoMessageRegistration = {
  readonly messageClasses: readonly CardanoMessageClass[];
  readonly handle: (message: Message<unknown>) => unknown;
};

/** Router registration identity shared by the default and native entries. */
export const CARDANO_MESSAGE_CLASSES: readonly CardanoMessageClass[] = [
  GetCardanoProviderStatusMsg,
  GetCardanoFinancialSnapshotMsg,
  GetCardanoTxHistoryMsg,
  LoadMoreCardanoTxHistoryMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoSyncStatusMsg,
  GetBlockfrostCredentialsMsg,
  SetBlockfrostCredentialsMsg,
  ClearBlockfrostCredentialsMsg,
  IsCardanoReadyMsg,
  ConfirmSendAdaTxDraftMsg,
  BuildSendAdaTxDraftMsg,
  RequestSendAdaTxDraftApprovalMsg,
  DiscardSendAdaTxDraftMsg,
];

export function registerCardanoMessages(
  registrations: readonly CardanoMessageRegistration[]
): Handler {
  return (env: Env, message: Message<unknown>) => {
    if (!env.isInternalMsg)
      throw new Error("This message is only supported for internal requests");
    for (const { messageClasses, handle } of registrations) {
      for (const messageClass of messageClasses) {
        if (message.constructor === messageClass) return handle(message);
      }
    }
    throw new Error("Unknown Cardano message");
  };
}
