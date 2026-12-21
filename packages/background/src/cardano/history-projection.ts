import {
  createSlotTimeCalc,
  getTxInputsValueAndAddress,
} from "@keplr-wallet/cardano";
import { projectCapturedTransaction } from "./history-summary";
import type { CardanoTxHistoryItem, CardanoTxHistoryAsset } from "./messages";

const warnedUnknownChains = new Set<string>();
/** Explicit fallback constants; never use another network's clock. */
export function slotToTimestampMs(
  slot: number,
  chainId: string
): number | undefined {
  if (!Number.isSafeInteger(slot) || slot < 0) return undefined;
  if (chainId === "cardano-preview") return (1_666_656_000 + slot) * 1000;
  if (chainId === "cardano-preprod") return (1_654_041_600 + slot) * 1000;
  if (chainId === "cardano-mainnet")
    return (
      (slot < 4_492_800
        ? 1_506_203_091 + slot * 20
        : 1_596_059_091 + slot - 4_492_800) * 1000
    );
  if (!warnedUnknownChains.has(chainId)) {
    warnedUnknownChains.add(chainId);
    console.warn("Unknown Cardano slot-time chain; timestamp omitted", chainId);
  }
  return undefined;
}
export function timestampResolver(
  chainId: string,
  eras?: Parameters<typeof createSlotTimeCalc>[0]
) {
  let calculate: ReturnType<typeof createSlotTimeCalc> | undefined;
  if (Array.isArray(eras) && eras.length) {
    try {
      calculate = createSlotTimeCalc(eras);
    } catch {
      /* explicit fallback below */
    }
  }
  return (slot: number | undefined): number | undefined => {
    if (slot === undefined || !Number.isSafeInteger(slot) || slot < 0)
      return undefined;
    if (calculate) {
      try {
        const ms = calculate(slot as Parameters<typeof calculate>[0]).getTime();
        if (Number.isFinite(ms)) return ms;
      } catch {
        /* fallback below */
      }
    }
    // Keep the explicit preprod explorer compatibility path.
    if (chainId === "cardano-preprod") return (1_655_683_200 + slot) * 1000;
    return slotToTimestampMs(slot, chainId);
  };
}
function valueAssets(value: any): Map<string, bigint> {
  const assets = value?.assets;
  if (assets instanceof Map) return assets;
  return new Map(
    Object.entries(assets || {}).map(([id, amount]) => [
      id,
      BigInt(String(amount)),
    ])
  );
}
export async function projectHistoryTransaction(
  tx: any,
  wallet: any,
  provider: any,
  addresses: readonly string[],
  chainId: string,
  eras?: Parameters<typeof createSlotTimeCalc>[0]
): Promise<CardanoTxHistoryItem> {
  // Resolve once: ADA and native assets must describe the same complete input set.
  let resolutionFailed = false;
  let resolved: Awaited<ReturnType<typeof getTxInputsValueAndAddress>> = [];
  try {
    resolved = (
      await getTxInputsValueAndAddress(tx.body?.inputs || [], provider, wallet)
    ).map((input) => ({
      ...input,
      value: input.value
        ? {
            ...input.value,
            assets: input.value.assets
              ? new Map(input.value.assets)
              : undefined,
          }
        : input.value,
    }));
  } catch {
    resolutionFailed = true;
  }
  const summary = resolutionFailed
    ? { isDegraded: true, direction: "unknown", amount: "0" }
    : await projectCapturedTransaction(
        tx,
        wallet,
        provider,
        addresses,
        resolved
      );
  const slot = Number(tx?.blockHeader?.slot);
  const fee =
    typeof tx.body?.fee === "object" ? tx.body.fee.coins : tx.body?.fee;
  const base: CardanoTxHistoryItem = {
    id: String(tx.id).toLowerCase(),
    status: "confirmed",
    direction: summary.direction as CardanoTxHistoryItem["direction"],
    amount: summary.isDegraded
      ? undefined
      : summary.direction === "self"
      ? "0"
      : summary.amount,
    isDegraded: summary.isDegraded,
    fee: fee === undefined ? undefined : String(fee),
    slot: Number.isSafeInteger(slot) && slot >= 0 ? slot : undefined,
    timestamp: timestampResolver(chainId, eras)(slot),
    toAddresses: Array.from(tx.body?.outputs || [], (output: any) =>
      String(output.address)
    ),
  };
  if (summary.isDegraded) return base;
  try {
    const own = new Set(addresses);
    const net = new Map<string, bigint>();
    const add = (value: any, sign: bigint) => {
      for (const [id, amount] of valueAssets(value))
        net.set(id, (net.get(id) || BigInt(0)) + sign * amount);
    };
    for (const input of resolved)
      if (own.has(String(input.address))) add(input.value, -BigInt(1));
    for (const output of tx.body?.outputs || [])
      if (own.has(String(output.address))) add(output.value, BigInt(1));
    const assets: CardanoTxHistoryAsset[] = [];
    for (const [assetId, amount] of net)
      if (amount !== BigInt(0))
        assets.push({
          assetId,
          amount: (amount < BigInt(0) ? -amount : amount).toString(),
          direction: amount < BigInt(0) ? "sent" : "received",
        });
    return {
      ...base,
      fromAddresses: [
        ...new Set(resolved.map((input) => String(input.address))),
      ],
      direction:
        base.direction === "self" && assets.length
          ? assets.some((asset) => asset.direction === "sent")
            ? "sent"
            : "received"
          : base.direction,
      assets: assets.length ? assets : undefined,
    };
  } catch {
    return {
      ...base,
      direction: "unknown",
      amount: undefined,
      assets: undefined,
      isDegraded: true,
    };
  }
}
