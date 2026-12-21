import { projectCardanoAssetMetadata } from "./financial-read";
import type { OutgoingRecord } from "./outgoing-journal";
import type { TransactionOwner } from "./transaction-types";
import type { CardanoTxHistoryItem } from "./messages";
/** The outgoing journal is the receipt authority, including when no manager is attached. */
export function projectCapturedReceipts(
  records: readonly OutgoingRecord[],
  owner: TransactionOwner,
  metadata?: ReadonlyMap<string, unknown>
): CardanoTxHistoryItem[] {
  return records
    .filter(
      ({ intent }) =>
        intent.owner.vaultId === owner.vaultId &&
        intent.owner.fullChainId === owner.fullChainId &&
        intent.owner.accountIndex === owner.accountIndex
    )
    .map(({ intent, status }) => {
      const amount = capturedAmount(
        intent.summary.amount,
        intent.summary.minAdaForTokens
      );
      return {
        id: intent.txId.toLowerCase(),
        status:
          status === "confirmed"
            ? "confirmed"
            : status === "rejected_before_dispatch"
            ? "failed"
            : status === "unknown"
            ? "unknown"
            : "pending",
        receiptStatus: status,
        direction: "sent",
        fromAddresses: [intent.summary.selectedAccountAddress],
        toAddresses: [intent.summary.to],
        amount,
        ...(amount === undefined ? { isDegraded: true } : {}),
        fee: intent.summary.fee,
        timestamp: intent.createdAt,
        assets: intent.summary.assets?.map((a) => {
          const meta = projectCardanoAssetMetadata(
            a.assetId,
            metadata?.get(a.assetId)
          );
          return {
            assetId: a.assetId,
            amount: a.amount,
            direction: "sent" as const,
            displayName: meta.name,
            ticker: meta.ticker,
            decimals: meta.decimals,
            fingerprint: meta.fingerprint,
            policyId: meta.policyId,
            assetName: meta.assetName,
          };
        }),
      };
    });
}

function capturedAmount(amount: string, delta: string): string | undefined {
  if (!/^\d+$/.test(amount) || (delta !== "" && !/^\d+$/.test(delta)))
    return undefined;
  return (BigInt(amount) + BigInt(delta || "0")).toString();
}
