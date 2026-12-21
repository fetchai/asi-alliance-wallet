import {
  CardanoNetwork,
  getBlockfrostChainNameFromNetwork,
  resetBlockfrostRateLimitTelemetry,
} from "@keplr-wallet/cardano";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
/** The Vault ack is the commit. Invalidation is synchronous, lazy create may fail later. */
export function afterBlockfrostCredentialsChanged(
  runtime: BlockfrostCredentialsRuntime,
  network: CardanoNetwork
): void {
  runtime.invalidate();
  resetBlockfrostRateLimitTelemetry(getBlockfrostChainNameFromNetwork(network));
}
