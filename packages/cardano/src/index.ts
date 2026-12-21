export type { CardanoPublicKeyCapability } from "./key-agent-capabilities";
export type {
  CardanoTransactionVerifiers,
  CardanoSigningSnapshot,
  CardanoSubmitClaim,
} from "./transaction-authorization";
export * from "./key-types";
export * from "./cardano-key-context";
export * from "./runtime-lease";
export * from "./wallet-manager";
export * from "./utils/network";
export * from "./constants/cardano-send-conflict";
export * from "./utils/send-minimum-violation";

import { Serialization, Cardano } from "@cardano-sdk/core";
/** Serialize the actual inspected SDK body; missing bodies fail closed. */
export function fingerprintCardanoTransactionBody(body: unknown): {
  bodyCbor: string;
  bodyHash: string;
} {
  if (!body || typeof body !== "object")
    throw new Error("Cardano draft body unavailable");
  const serialized = Serialization.TransactionBody.fromCore(
    body as Cardano.TxBody
  );
  const bodyCbor = serialized.toCbor();
  const bodyHash = serialized.hash();
  if (!bodyCbor || !/^[a-f0-9]{64}$/.test(bodyHash))
    throw new Error("Cardano draft body fingerprint unavailable");
  return { bodyCbor, bodyHash };
}

export { getTxInputsValueAndAddress } from "./wallet/lib/get-inputs-value";

export * from "./utils";
export * as CardanoApi from "./api";
export { buildTx, signAndSubmit } from "./api/extension/wallet";
export type {
  CardanoSendConfirmation,
  CardanoSendReceipt,
} from "./api/extension/wallet";
export * as Wallet from "./wallet";

export * from "./adapters/blockfrost-config-resolver";
export type { BlockfrostConfig } from "./adapters/env-adapter";
export { getBlockfrostConfigs } from "./adapters/env-adapter";
export { getBlockfrostChainNameFromNetwork } from "./utils/blockfrost-network-mapper";
export { resetBlockfrostRateLimitTelemetry } from "./wallet/lib/blockfrost-request-guard";

export {
  isBlockfrostRateLimitError,
  getBlockfrostFailureCode,
} from "./adapters/blockfrost-error-classifier";
export type { BlockfrostFailureCode } from "./adapters/blockfrost-error-classifier";
export {
  wasRateLimitedRecently,
  getBlockfrostProviderFailure,
} from "./wallet/lib/blockfrost-request-guard";

export { createSlotTimeCalc } from "@cardano-sdk/core";
export {
  CardanoTxHistoryLoader,
  deduplicateHistory,
} from "./wallet/lib/tx-history-loader";
