/** Construction-only verifiers. No issuer or mutable permit is exported. */
export type CardanoSigningSnapshot = Readonly<{
  bodyCbor: string;
  bodyHash: string;
  contextJson: string;
  optionsJson: string;
}>;
export type CardanoSubmitClaim = Readonly<{
  operationId: string;
  txId: string;
  signedTransaction: string;
  owner: Readonly<{
    vaultId: string;
    accountIndex: number;
    fullChainId: string;
  }>;
  /** Synchronously consumes the private one-use ticket at scheduled dispatch. */
  consumeDispatch(): void;
}>;
export type CardanoTransactionVerifiers = Readonly<{
  consumeSigning(snapshot: CardanoSigningSnapshot): void;
  claimSubmission(signedTransaction: string): CardanoSubmitClaim;
}>;
export function transactionAuthorizationDenied(): never {
  throw new Error("Cardano transaction authorization required");
}
