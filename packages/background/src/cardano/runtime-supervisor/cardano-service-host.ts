import {
  CardanoWalletManager,
  getCardanoNetworkFromChainId,
} from "@keplr-wallet/cardano";
import type { CardanoWalletManagerCreateOptions } from "@keplr-wallet/cardano";
import { VaultService } from "../../vault";
import { RuntimeCreateContext } from "./types";

/** Captured vault secret stays within background and never enters a message/store. */
export async function createVaultRuntime(
  vault: VaultService,
  context: RuntimeCreateContext,
  options: Pick<
    CardanoWalletManagerCreateOptions,
    "blockfrostConfig" | "transactionVerifiers"
  > = {}
): Promise<CardanoWalletManager> {
  context.assertStillOwner();
  const guard = vault.captureOperationGuard();
  const record = vault.getVault("keyRing", context.owner.vaultId);
  if (!record || record.insensitive["keyRingType"] !== "mnemonic")
    throw new Error("Cardano requires mnemonic vault");
  const secret = vault.decrypt(record.sensitive);
  const words = secret["mnemonic"];
  if (typeof words !== "string" || words.trim().split(/\s+/).length !== 24)
    throw new Error("Cardano requires 24-word mnemonic");
  const candidate = await CardanoWalletManager.create({
    ...options,
    mnemonicWords: words.trim().split(/\s+/),
    accountIndex: context.owner.accountIndex,
    network: getCardanoNetworkFromChainId(context.owner.fullChainId),
    chainId: context.owner.fullChainId,
    runtimeGeneration: context.owner.runtimeGeneration,
    runtimeLease: context.runtimeLease,
  });
  try {
    guard();
    context.assertStillOwner();
    context.runtimeLease.assertActive("host.before_attach");
  } catch (error) {
    candidate.dispose();
    throw error;
  }
  return candidate;
}
