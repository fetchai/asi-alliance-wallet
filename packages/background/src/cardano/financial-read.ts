/** Public read data only. These version fields are fences, never a runtime lease. */
export interface CardanoFinancialOwner {
  bootId: string;
  vaultId: string;
  accountIndex: number;
  fullChainId: string;
  authorityRevision: number;
  vaultSessionEpoch: number;
  selectionEpoch: number;
  runtimeGeneration: number;
  configGeneration: number;
}
export interface CardanoFinancialAsset {
  assetId: string;
  quantity: string;
  name?: string;
  ticker?: string;
  decimals?: number;
  fingerprint?: string;
  policyId?: string;
  assetName?: string;
  imageUrl?: string;
  isNft?: boolean;
  supply?: string;
}
export interface CardanoFinancialSnapshot {
  owner: CardanoFinancialOwner;
  address: string;
  available: string;
  total: string;
  assets: CardanoFinancialAsset[];
  metadataState: "available" | "partial";
}

function quantity(value: unknown): string {
  if (typeof value !== "bigint" || value < BigInt(0))
    throw new Error("Cardano balance unavailable");
  return value.toString();
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Map)
    ? (value as Record<string, unknown>)
    : undefined;
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
/** Serialize only an explicit allowlist; SDK objects can contain Maps/bigints. */
export function serializeCardanoFinancialBalance(
  raw: unknown
): Pick<
  CardanoFinancialSnapshot,
  "available" | "total" | "assets" | "metadataState"
> {
  const balance = record(raw);
  const utxo = record(balance?.["utxo"]);
  const available = record(utxo?.["available"]);
  const total = record(utxo?.["total"]);
  const assetMap = available?.["assets"];
  if (assetMap !== undefined && !(assetMap instanceof Map))
    throw new Error("Cardano balance unavailable");
  const infos = balance?.["assetInfo"];
  let partial = false;
  const assets: CardanoFinancialAsset[] = [];
  for (const [assetId, amount] of assetMap || new Map()) {
    if (typeof assetId !== "string" || !/^[a-f0-9]{56,120}$/.test(assetId))
      throw new Error("Cardano balance unavailable");
    const info = record(infos instanceof Map ? infos.get(assetId) : undefined);
    const metadata = projectCardanoAssetMetadata(assetId, info);
    if (metadata.decimals === undefined || !info?.["tokenMetadata"])
      partial = true;
    assets.push({ assetId, quantity: quantity(amount), ...metadata });
  }
  assets.sort((a, b) => a.assetId.localeCompare(b.assetId));
  return {
    available: quantity(available?.["coins"]),
    total: quantity(total?.["coins"]),
    assets,
    metadataState: partial ? "partial" : "available",
  };
}

/** Source metadata algorithms run in the background on the existing SDK result. */
export function projectCardanoAssetMetadata(
  assetId: string,
  raw: unknown
): Omit<CardanoFinancialAsset, "assetId" | "quantity"> {
  const info = record(raw);
  const registry =
    record(info?.["tokenMetadata"]) ||
    record(info?.["token_registry_metadata"]);
  const nft = record(info?.["nftMetadata"]) || record(info?.["cip68_metadata"]);
  const policyId = assetId.slice(0, 56);
  const assetName = assetId.slice(56);
  let ascii: string | undefined;
  if (/^(?:[a-f0-9]{2})*$/i.test(assetName)) {
    const codes = assetName.match(/../g)?.map((hex) => parseInt(hex, 16)) || [];
    if (codes.length && codes.every((code) => code >= 32 && code <= 126))
      ascii = String.fromCharCode(...codes);
  }
  const fingerprint = text(info?.["fingerprint"]);
  const ticker = text(registry?.["ticker"]);
  const decimalsValue = registry?.["decimals"] ?? info?.["decimals"];
  const decimals =
    typeof decimalsValue === "number" &&
    Number.isInteger(decimalsValue) &&
    decimalsValue >= 0 &&
    decimalsValue <= 255
      ? decimalsValue
      : undefined;
  const supplyValue = info?.["supply"] ?? info?.["total_supply"];
  const supply =
    typeof supplyValue === "bigint"
      ? supplyValue.toString()
      : typeof supplyValue === "string" && /^\d+$/.test(supplyValue)
      ? supplyValue
      : undefined;
  const artwork = text(registry?.["icon"]) || text(registry?.["logo"]);
  const imageUrl =
    safeArtwork(artwork, true) || safeArtwork(text(nft?.["image"]));
  return {
    policyId,
    assetName,
    name:
      text(registry?.["name"]) ||
      text(nft?.["name"]) ||
      text(info?.["asset_name_ascii"]) ||
      ascii ||
      fingerprint ||
      assetId.slice(0, 12),
    ticker,
    decimals,
    fingerprint,
    imageUrl,
    supply,
    isNft: supply === "1" || assetName.startsWith("000de140") || !!nft,
  };
}

/** Installed SDK icon plus raw registry logo compatibility; never arbitrary data URLs. */
function safeArtwork(
  value: string | undefined,
  base64 = false
): string | undefined {
  if (!value || value.length > 1000000) return undefined;
  if (/^https:\/\//.test(value)) {
    try {
      return new URL(value).protocol === "https:" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^ipfs:\/\/[a-zA-Z0-9/._-]+$/.test(value))
    return "https://ipfs.io/ipfs/" + value.slice(7);
  const data =
    /^data:image\/(png|jpeg|gif|webp);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(
      value
    );
  if (data && data[2].length % 4 === 0) return value;
  if (base64 && /^[a-zA-Z0-9+/]+={0,2}$/.test(value) && value.length % 4 === 0)
    return "data:image/png;base64," + value;
  return undefined;
}
