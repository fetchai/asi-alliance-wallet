import { Cardano } from "@cardano-sdk/core";
import { firstValueFrom } from "rxjs";

import { TX } from "../../config";

import type { UnwitnessedTx } from "@cardano-sdk/tx-construction";
import type { CardanoWalletManager } from "../../wallet-manager";

/**
 * Builds Cardano transaction using lace-style pattern
 * Reused from Lace (packages/nami/src/api/extension/wallet.ts)
 * Adapted for CardanoWalletManager instead of ObservableWallet
 */
export const buildTx = async ({
  output,
  auxiliaryData,
  walletManager,
}: Readonly<{
  output: any; // Accepts Cardano.TxOut (preferred), Serialization.TransactionOutput, or simple objects
  auxiliaryData: any; // Accepts both Serialization.AuxiliaryData and simple objects
  walletManager: CardanoWalletManager;
}>): Promise<UnwitnessedTx> => {
  const txBuilder = walletManager.createTxBuilder();
  // Extract metadata from auxiliaryData (lace-style: auxiliaryData.metadata()?.toCore())
  const metadata =
    auxiliaryData?.metadata?.()?.toCore?.() || auxiliaryData?.blob;

  const tip = await firstValueFrom(walletManager.tip$);

  // Add output: prefer Cardano.TxOut directly (modern Lace pattern from useInitializeTx.ts)
  // Old lace pattern: Serialization.TransactionOutput → output.toCore()
  // Modern lace pattern: Cardano.TxOut → txBuilder.addOutput() directly
  if (output.toCore && typeof output.toCore === "function") {
    // Old pattern: Serialization.TransactionOutput with toCore() method
    txBuilder.addOutput(output.toCore());
  } else {
    // Modern pattern: Cardano.TxOut or simple object with address + value
    txBuilder.addOutput(output);
  }

  if (metadata) {
    txBuilder.metadata(metadata);
  }

  const tipSlot = (tip as { slot: number }).slot;
  txBuilder.setValidityInterval({
    invalidHereafter: Cardano.Slot(tipSlot + TX.invalid_hereafter),
  });

  return txBuilder.build();
};

/** The only supported signing bridge is the background coordinator's
 * confirmation. Arbitrary {tx, walletManager} signing is not supported:
 * generic/delegation drafts have no approval contract and cannot use this
 * bridge.
 */
export type CardanoSendConfirmation = Readonly<{
  approvalId: string;
  expectedSummaryHash: string;
  expectedPayloadHash: string;
  password: string;
  chainId: string;
}>;
export type CardanoSendReceipt = {
  operationId: string;
  txId: string;
  owner: { vaultId: string; accountIndex: number; fullChainId: string };
  status: "accepted" | "unknown";
};
export const signAndSubmit = async ({
  coordinator,
  confirmation,
}: Readonly<{
  coordinator: {
    confirmSendAdaTxDraft(
      request: CardanoSendConfirmation
    ): Promise<CardanoSendReceipt>;
  };
  confirmation: CardanoSendConfirmation;
}>): Promise<CardanoSendReceipt> => {
  if (
    !confirmation ||
    typeof confirmation.password !== "string" ||
    !confirmation.password
  )
    throw new Error("Cardano spending password required");
  if (!coordinator || typeof coordinator.confirmSendAdaTxDraft !== "function")
    throw new Error("Cardano coordinator approval required");
  return coordinator.confirmSendAdaTxDraft({ ...confirmation });
};
