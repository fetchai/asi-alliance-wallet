import { getTxInputsValueAndAddress } from "@keplr-wallet/cardano";

/** Captured-chain projection; unavailable input data must never imply an asset transfer. */
export async function projectCapturedTransaction(
  tx: any,
  wallet: any,
  provider: any,
  addresses: readonly string[],
  resolvedInputs?: Awaited<ReturnType<typeof getTxInputsValueAndAddress>>
) {
  const own = new Set(addresses);
  const coins = (v: any) => BigInt(v?.coins ?? 0);
  try {
    const inputs = tx.body.inputs ?? [];
    const resolved =
      resolvedInputs ??
      (await getTxInputsValueAndAddress(inputs, provider, wallet));
    if (
      resolved.length !== inputs.length ||
      resolved.some((i) => !i.address || !i.value)
    )
      throw new Error("Unresolved transaction inputs");
    const outgoing = resolved
      .filter((i) => own.has(String(i.address)))
      .reduce((sum, i) => sum + coins(i.value), BigInt(0));
    const incoming = (tx.body.outputs ?? [])
      .filter((o: any) => own.has(String(o.address)))
      .reduce((sum: bigint, o: any) => sum + coins(o.value), BigInt(0));
    const net = incoming - outgoing;
    const fee = coins(
      typeof tx.body.fee === "object" ? tx.body.fee : { coins: tx.body.fee }
    );
    const abs = -net;
    return {
      id: String(tx.id),
      isDegraded: false,
      direction:
        net > 0
          ? "received"
          : net < 0
          ? abs === fee
            ? "self"
            : "sent"
          : "self",
      amount: String(
        net > 0 ? net : net < 0 ? (abs > fee ? abs - fee : abs) : BigInt(0)
      ),
    };
  } catch {
    return {
      id: String(tx.id),
      isDegraded: true,
      direction: "unknown",
      amount: "0",
      assets: undefined,
    };
  }
}
