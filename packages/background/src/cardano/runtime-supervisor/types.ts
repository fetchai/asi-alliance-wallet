import type { CardanoRuntimeLease } from "@keplr-wallet/cardano";

/** Immutable boot-local grant. Never persisted or sent to the foreground. */
export type CardanoRuntimeOwner = {
  bootId: string;
  vaultId: string;
  accountIndex: number;
  fullChainId: string;
  authorityRevision: number;
  vaultSessionEpoch: number;
  selectionEpoch: number;
  runtimeGeneration: number;
  configGeneration: number;
};
export type RuntimeCreateContext = {
  owner: Readonly<CardanoRuntimeOwner>;
  runtimeLease: CardanoRuntimeLease;
  assertStillOwner: () => void;
};
export type CardanoRuntimeHost = {
  getAttachedInstanceId: () => string | undefined;
  invalidateAdvertisedReadiness: () => void;
  isReady: () => boolean;
  disposeRuntimeIfInstance: (instanceId: string | undefined) => boolean;
  createAndAttach: (context: RuntimeCreateContext) => Promise<void>;
};
