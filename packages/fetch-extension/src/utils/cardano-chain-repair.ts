import {
  EnsureCompatibleAccountNetworkMsg,
  KeyInfo,
} from "@keplr-wallet/background";
import { BACKGROUND_PORT, MessageRequester } from "@keplr-wallet/router";

export function hasKnownUnsupportedCardanoWallet(
  info: KeyInfo | undefined
): boolean {
  if (!info) return false;
  if (info.type !== "mnemonic") return true;
  const metadata = info.insensitive["cardano"];
  return (
    !!metadata &&
    typeof metadata === "object" &&
    metadata["version"] === 1 &&
    metadata["capability"] === "unsupported"
  );
}

/** Captured advisory request; the backend rechecks selected identity and network
 * revision inside its existing owners. Unknown legacy capability stays unknown. */
export async function repairSelectedCardanoChain(context: {
  selected: KeyInfo | undefined;
  chainId: string;
  networkRevision: number;
  cardano: boolean;
  requester: MessageRequester;
  syncNetwork(): Promise<"applied" | "retry-scheduled">;
}): Promise<"unchanged" | "applied" | "retry-scheduled"> {
  if (
    !context.cardano ||
    !context.selected?.isSelected ||
    !hasKnownUnsupportedCardanoWallet(context.selected)
  )
    return "unchanged";
  await context.requester.sendMessage(
    BACKGROUND_PORT,
    new EnsureCompatibleAccountNetworkMsg(
      context.selected.id,
      context.chainId,
      context.networkRevision
    )
  );
  return context.syncNetwork();
}
