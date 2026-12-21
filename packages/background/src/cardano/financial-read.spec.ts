import { createRequire } from "module";
import path from "path";
import {
  projectCardanoAssetMetadata,
  serializeCardanoFinancialBalance,
} from "./financial-read";
const assetId = "ab".repeat(28) + "01";
const raw = () => ({
  utxo: {
    available: {
      coins: BigInt("9007199254740993"),
      assets: new Map([[assetId, BigInt(7)]]),
    },
    total: { coins: BigInt("9007199254740994") },
  },
  assetInfo: new Map(),
});
test("JSON-safe precision and explicit missing metadata", () => {
  const dto = serializeCardanoFinancialBalance(raw());
  expect(JSON.parse(JSON.stringify(dto))).toMatchObject({
    available: "9007199254740993",
    total: "9007199254740994",
    assets: [{ assetId, quantity: "7" }],
    metadataState: "partial",
  });
});
test("known zero is distinct from malformed/missing data", () => {
  expect(() => serializeCardanoFinancialBalance(undefined)).toThrow(
    "unavailable"
  );
  expect(() =>
    serializeCardanoFinancialBalance({ utxo: { available: { coins: 0 } } })
  ).toThrow("unavailable");
  expect(
    serializeCardanoFinancialBalance({
      utxo: { available: { coins: BigInt(0) }, total: { coins: BigInt(0) } },
    })
  ).toMatchObject({ available: "0", total: "0", assets: [] });
});
test("allowlisted metadata only, deterministic asset order", () => {
  const value = raw();
  value.assetInfo.set(assetId, {
    tokenMetadata: { name: "Public token", ticker: "TOK", decimals: 2 },
    secret: "omit",
    supply: BigInt(9),
  });
  expect(serializeCardanoFinancialBalance(value)).toMatchObject({
    assets: [{ name: "Public token", ticker: "TOK", decimals: 2 }],
    metadataState: "available",
  });
  expect(JSON.stringify(serializeCardanoFinancialBalance(value))).not.toContain(
    "omit"
  );
});

test("registry name/decimals/logo and ticker presentation; exact ASCII fallback", () => {
  const id = "ab".repeat(28) + "544f4b";
  expect(
    projectCardanoAssetMetadata(id, {
      tokenMetadata: {
        name: "Token",
        ticker: "TOK",
        decimals: 2,
        logo: "aGVsbG8=",
      },
      decimals: 9,
    })
  ).toMatchObject({
    name: "Token",
    ticker: "TOK",
    decimals: 2,
    imageUrl: "data:image/png;base64,aGVsbG8=",
    policyId: "ab".repeat(28),
    assetName: "544f4b",
  });
  expect(projectCardanoAssetMetadata(id, {}).name).toBe("TOK");
});
test("fingerprint/id fallback and malformed metadata remains unknown", () => {
  const id = "ab".repeat(28) + "01";
  expect(
    projectCardanoAssetMetadata(id, {
      fingerprint: "asset1public",
      tokenMetadata: { decimals: -1, logo: "<svg>" },
    })
  ).toMatchObject({ name: "asset1public" });
  expect(projectCardanoAssetMetadata(id, {}).name).toBe(id.slice(0, 12));
  expect(
    projectCardanoAssetMetadata(id, { tokenMetadata: { decimals: -1 } })
      .decimals
  ).toBeUndefined();
  expect(
    projectCardanoAssetMetadata(id, { tokenMetadata: { logo: "<svg>" } })
      .imageUrl
  ).toBeUndefined();
});
test("NFT supply1, CIP67label222 and CIP68 independently identify NFT", () => {
  const policy = "ab".repeat(28);
  expect(
    projectCardanoAssetMetadata(policy + "01", { supply: BigInt(1) }).isNft
  ).toBe(true);
  expect(projectCardanoAssetMetadata(policy + "000de140ff", {}).isNft).toBe(
    true
  );
  expect(
    projectCardanoAssetMetadata(policy + "01", {
      nftMetadata: { name: "NFT", image: "ipfs://public/image" },
    })
  ).toMatchObject({
    isNft: true,
    imageUrl: "https://ipfs.io/ipfs/public/image",
  });
  expect(
    projectCardanoAssetMetadata(policy + "01", { nftMetadata: [] }).isNft
  ).toBe(false);
});

test("C3 actual installed BlockfrostAssetProvider logo becomes SDK icon then projected artwork", async () => {
  const sdkRequire = createRequire(
    path.resolve(__dirname, "../../../cardano/package.json")
  );
  const { Cardano } = sdkRequire("@cardano-sdk/core");
  const { BlockfrostAssetProvider } = sdkRequire(
    "@cardano-sdk/cardano-services-client"
  );
  const id = "ab".repeat(28) + "544f4b";
  const response = {
    policy_id: "ab".repeat(28),
    quantity: "100",
    fingerprint: Cardano.AssetFingerprint.fromParts(
      "ab".repeat(28) as any,
      "544f4b" as any
    ),
    metadata: { name: "Token", ticker: "TOK", decimals: 2, logo: "aGVsbG8=" },
  };
  const provider = new BlockfrostAssetProvider(
    { request: async () => response } as any,
    {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as any
  );
  const info = await provider.getAsset({
    assetId: id as any,
    extraData: { tokenMetadata: true, nftMetadata: true },
  });
  expect(info.tokenMetadata?.icon).toBe("aGVsbG8=");
  expect(projectCardanoAssetMetadata(id, info)).toMatchObject({
    name: "Token",
    ticker: "TOK",
    decimals: 2,
    imageUrl: "data:image/png;base64,aGVsbG8=",
    fingerprint: response.fingerprint,
  });
});
it.each([
  "javascript:alert(1)",
  "data:image/svg+xml;base64,PHN2Zz4=",
  "<svg>",
  "abc",
])("C3 invalid artwork %s is not rendered", (icon) => {
  expect(
    projectCardanoAssetMetadata(assetId, { tokenMetadata: { icon } }).imageUrl
  ).toBeUndefined();
});
it.each([
  "https://images.invalid/art.png",
  "ipfs://public/art.png",
  "data:image/webp;base64,aGVsbG8=",
])("C3 safe SDK icon URI %s survives", (icon) => {
  expect(
    projectCardanoAssetMetadata(assetId, {
      tokenMetadata: { icon },
      cip68_metadata: { name: "NFT" },
    }).imageUrl
  ).toBe(
    icon.startsWith("ipfs://") ? "https://ipfs.io/ipfs/public/art.png" : icon
  );
});
