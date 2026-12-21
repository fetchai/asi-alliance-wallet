import { createRequire } from "module";
import path from "path";
import { projectCardanoAssetMetadata } from "../../../../background/src/cardano/financial-read";
import { cardanoAssetCurrency } from "./asset-info";
test("C3 actual SDK provider icon projection reaches registry currency coinImageUrl", async () => {
  const publicRequire = createRequire(
    path.resolve(__dirname, "../../../../background/package.json")
  );
  const { BlockfrostAssetProvider } = publicRequire(
    "@cardano-sdk/cardano-services-client"
  );
  const { Cardano } = publicRequire("@cardano-sdk/core");
  const id = "ab".repeat(28) + "544f4b";
  const provider = new BlockfrostAssetProvider(
    {
      request: async () => ({
        policy_id: "ab".repeat(28),
        quantity: "100",
        fingerprint: Cardano.AssetFingerprint.fromParts(
          "ab".repeat(28),
          "544f4b"
        ),
        metadata: {
          logo: "aGVsbG8=",
          name: "Token",
          ticker: "TOK",
          decimals: 2,
        },
      }),
    },
    { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  );
  const info = await provider.getAsset({
    assetId: id,
    extraData: { tokenMetadata: true, nftMetadata: true },
  });
  const metadata = projectCardanoAssetMetadata(id, info);
  expect(
    cardanoAssetCurrency({
      assetId: id,
      quantity: "9007199254740993",
      ...metadata,
    })
  ).toMatchObject({
    coinImageUrl: "data:image/png;base64,aGVsbG8=",
    coinDenom: "TOK",
    coinDecimals: 2,
  });
  expect(
    cardanoAssetCurrency({
      assetId: id,
      quantity: "1",
      ...projectCardanoAssetMetadata(id, {
        cip68_metadata: { name: "NFT", image: "ipfs://public/nft" },
        supply: BigInt(1),
      }),
    })
  ).toMatchObject({
    isNft: true,
    coinImageUrl: "https://ipfs.io/ipfs/public/nft",
  });
});
