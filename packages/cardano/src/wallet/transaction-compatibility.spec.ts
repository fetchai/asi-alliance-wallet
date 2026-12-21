import { of } from "rxjs";
import { Cardano, Serialization } from "@cardano-sdk/core";
import { buildDelegation } from "./lib/build-delegation";
import { setMissingCoins } from "./lib/set-missing-coins";
import { getTotalMinimumCoins } from "./lib/get-total-minimum-coins";
import {
  buildTransactionProps,
  convertAssetsToBigInt,
} from "./lib/build-transaction-props";
import { formatAssetAmount } from "../utils/format-asset-amount";
import { parseAssetId } from "../utils/parse-asset-id";
import { lovelacesToAdaString } from "../utils/lovelaces-to-ada-string";
import { isNFT, mayBeNFT } from "./util/is-nft";
import {
  assetsToValue,
  fromAssetUnit,
  convertMetadataPropToString,
  fromLabel,
  minAdaRequired,
} from "../api/util";
import { displayUnit, toUnit } from "../api/extension";
import { signAndSubmit, buildTx } from "../api/extension/wallet";
import {
  parseCardanoUiError,
  encodeCardanoUiError,
} from "../utils/ui-error-contract";
import {
  validateWalletName,
  validateAddressBookName,
  hasAddressBookItem,
} from "../utils/validators/address-book";

const assetId = "ab".repeat(28) + "544f4b454e";
const address = Cardano.EnterpriseAddress.fromCredentials(0, {
  type: Cardano.CredentialType.KeyHash,
  hash: "aa".repeat(28) as any,
})
  .toAddress()
  .toBech32() as Cardano.PaymentAddress;

test("native asset units, metadata labels, precision and minimum totals", () => {
  expect(parseAssetId(assetId)).toEqual({
    policyId: "ab".repeat(28),
    assetName: "544f4b454e",
  });
  expect(formatAssetAmount("1234567890123456789", 6)).toBe(
    "1234567890123.456789"
  );
  expect(formatAssetAmount("123", 0)).toBe("123");
  expect(lovelacesToAdaString("1234567")).toBe("1.23");
  expect(lovelacesToAdaString("1234567", 6)).toBe("1.234567");
  expect(toUnit("1,234.1234567")).toBe("1234123457");
  expect(displayUnit("1234567")).toBe(1.234567);
  expect(convertMetadataPropToString(["one", "two"])).toBe("onetwo");
  expect(fromLabel("000de140")).toBe(222);
  expect(fromLabel("000de150")).toBeNull();
  expect(fromAssetUnit(assetId)).toEqual({
    policyId: "ab".repeat(28),
    name: "544f4b454e",
    label: null,
  });
  expect(
    assetsToValue([
      { unit: "lovelace", quantity: "2000000" },
      { unit: assetId, quantity: "2" },
      { unit: assetId, quantity: "3" },
    ]).toCore()
  ).toEqual({ coins: 2000000n, assets: new Map([[assetId, 5n]]) });
  expect(
    getTotalMinimumCoins(
      new Map([
        [
          {} as any,
          {
            minimumCoin: 123n,
            coinMissing: 2n,
            tokenBundleSizeExceedsLimit: false,
            negativeAssetQty: false,
          },
        ],
        [
          {} as any,
          {
            minimumCoin: 456n,
            coinMissing: 3n,
            tokenBundleSizeExceedsLimit: false,
            negativeAssetQty: false,
          },
        ],
      ])
    )
  ).toEqual({ minimumCoin: "579", coinMissing: "5" });
  expect(getTotalMinimumCoins(undefined as any)).toEqual({
    minimumCoin: "0",
    coinMissing: "0",
  });
});

test("transaction props retain amount/assets/memo and real SDK minADA", () => {
  const assetsInfo = new Map([
    [assetId, { tokenMetadata: { decimals: 2 } }],
  ]) as any;
  expect(
    convertAssetsToBigInt(new Map([[assetId as any, "1.23"]]), assetsInfo)
  ).toEqual(new Map([[assetId, 123n]]));
  const props = buildTransactionProps({
    outputsMap: new Map([
      [
        "one",
        {
          address,
          value: {
            coins: "2000000",
            assets: new Map([[assetId as any, "1.23"]]),
          },
        },
      ],
    ]),
    assetsInfo,
    metadata: "memo",
  });
  expect([...props.outputs!][0]).toMatchObject({
    address,
    value: { coins: 2000000n, assets: new Map([[assetId, 123n]]) },
  });
  expect(props.auxiliaryData).toBeDefined();
  const sourceOutput = { address, value: { coins: 1n } };
  const minimums = new Map([
    [
      sourceOutput,
      {
        minimumCoin: 1000000n,
        coinMissing: 999999n,
        tokenBundleSizeExceedsLimit: false,
        negativeAssetQty: false,
      },
    ],
  ]);
  expect(
    [...setMissingCoins(minimums, new Set([sourceOutput])).outputs!][0].value
      .coins
  ).toBe(1000000n);
  expect(sourceOutput.value.coins).toBe(1n);
  expect(
    [
      ...setMissingCoins(new Map(), new Set([sourceOutput]), {
        minCoinToSend: 2,
      }).outputs!,
    ][0].value.coins
  ).toBe(2n);

  const output = {
    address,
    value: { coins: 2000000n, assets: new Map([[assetId as any, 123n]]) },
  };
  expect(BigInt(minAdaRequired(output, 4310n))).toBeGreaterThan(0n);
  expect(
    minAdaRequired(Serialization.TransactionOutput.fromCore(output), 4310n)
  ).toBe(minAdaRequired(output, 4310n));
});

test.each([false, true])(
  "delegation registration/delegation certificates registered=%s",
  async (registered) => {
    const rewardAddress = Cardano.RewardAddress.fromCredentials(0, {
      type: Cardano.CredentialType.KeyHash,
      hash: "aa".repeat(28) as any,
    })
      .toAddress()
      .toBech32() as Cardano.RewardAccount;
    const wallet = {
      delegation: {
        rewardAccounts$: of([
          {
            address: rewardAddress,
            credentialStatus: registered
              ? Cardano.StakeCredentialStatus.Registered
              : Cardano.StakeCredentialStatus.Unregistered,
          },
        ]),
      },
    };
    const pool = "pool1synthetic" as Cardano.PoolId;
    const props = await buildDelegation(wallet as any, pool);
    expect(props.certificates?.map((c) => c.__typename)).toEqual(
      registered
        ? [Cardano.CertificateType.StakeDelegation]
        : [
            Cardano.CertificateType.StakeRegistration,
            Cardano.CertificateType.StakeDelegation,
          ]
    );
    expect(props.certificates?.[props.certificates.length - 1]).toMatchObject({
      poolId: pool,
      stakeCredential: {
        type: Cardano.CredentialType.KeyHash,
        hash: "aa".repeat(28),
      },
    });
  }
);

test("buildTx preserves output conversion metadata and the tip TTL", async () => {
  const builder = {
    addOutput: jest.fn(),
    metadata: jest.fn(),
    setValidityInterval: jest.fn(),
    build: jest.fn(() => "draft"),
  };
  const output = { address, value: { coins: 2000000n } };
  const manager = { createTxBuilder: () => builder, tip$: of({ slot: 100 }) };
  expect(
    await buildTx({
      output: { toCore: () => output },
      auxiliaryData: { blob: new Map([[674n, "memo"]]) },
      walletManager: manager as any,
    })
  ).toBe("draft");
  expect(builder.addOutput).toHaveBeenCalledWith(output);
  expect(builder.metadata).toHaveBeenCalledWith(new Map([[674n, "memo"]]));
  expect(builder.setValidityInterval).toHaveBeenCalledWith({
    invalidHereafter: 21700,
  });
});

test("explicit confirmation bridge refuses absent password/coordinator", async () => {
  const confirmation = {
    approvalId: "a".repeat(32),
    expectedSummaryHash: "b".repeat(64),
    expectedPayloadHash: "c".repeat(64),
    password: "",
    chainId: "cardano-preview",
  };
  const confirm = jest.fn();
  await expect(
    signAndSubmit({
      coordinator: { confirmSendAdaTxDraft: confirm },
      confirmation,
    })
  ).rejects.toThrow("password required");
  expect(confirm).not.toHaveBeenCalled();
  await expect(
    signAndSubmit({
      coordinator: undefined as any,
      confirmation: { ...confirmation, password: "public" },
    })
  ).rejects.toThrow("approval required");
});

test("NFT/UI errors and address-book validators stay precise", () => {
  expect(isNFT({ supply: 1n } as any)).toBe(true);
  expect(isNFT({ supply: 2n } as any)).toBe(false);
  expect(mayBeNFT()).toBe(true);
  expect(
    parseCardanoUiError(
      encodeCardanoUiError("password_required", "Enter password")
    )
  ).toEqual({ code: "password_required", message: "Enter password" });
  expect(validateWalletName(" name")).toBe("Name has white space");
  expect(validateAddressBookName("x".repeat(21)).valid).toBe(false);
  expect(
    hasAddressBookItem([{ name: "one", address }], {
      name: "one",
      address: "other",
    })[0]
  ).toBe(true);
});
