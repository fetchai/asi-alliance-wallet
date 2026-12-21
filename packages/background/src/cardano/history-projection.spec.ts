jest.mock("@keplr-wallet/cardano", () => ({
  ...jest.requireActual("@keplr-wallet/cardano"),
  getTxInputsValueAndAddress: jest.fn(),
}));
import { getTxInputsValueAndAddress } from "@keplr-wallet/cardano";
import { projectHistoryTransaction } from "./history-projection";
import { projectCapturedReceipts } from "./cardano-pending-history";
const resolve = getTxInputsValueAndAddress as jest.Mock;
test("degraded missing input retains item fee slot and no invented zero/asset transfer", async () => {
  resolve.mockRejectedValueOnce(Error("unavailable"));
  const item = await projectHistoryTransaction(
    {
      id: "AB".repeat(32),
      body: { inputs: [{}], outputs: [], fee: BigInt("123") },
      blockHeader: { slot: 1 },
    },
    {},
    {},
    ["own"],
    "cardano-preview"
  );
  expect(item).toMatchObject({
    id: "ab".repeat(32),
    direction: "unknown",
    isDegraded: true,
    fee: "123",
    slot: 1,
  });
  expect(item.amount).toBeUndefined();
  expect(item.assets).toBeUndefined();
});
test("native asset-only transfer direction preserves exact bigint and resolved source addresses", async () => {
  resolve.mockResolvedValue([
    {
      address: "own",
      value: {
        coins: BigInt("1000"),
        assets: new Map([["token", BigInt("9007199254740993")]]),
      },
    },
  ]);
  const item = await projectHistoryTransaction(
    {
      id: "ab".repeat(32),
      body: {
        inputs: [{}],
        outputs: [
          {
            address: "own",
            value: { coins: BigInt("990"), assets: new Map() },
          },
        ],
        fee: BigInt("10"),
      },
      blockHeader: { slot: 1 },
    },
    {},
    {},
    ["own"],
    "cardano-preview"
  );
  expect(item).toMatchObject({
    direction: "sent",
    amount: "0",
    assets: [
      { assetId: "token", amount: "9007199254740993", direction: "sent" },
    ],
    fromAddresses: ["own"],
  });
});
test("journal receipt phases stay accurate and vault/full-chain/account filter has no cross-owner leakage", () => {
  const owner = {
    vaultId: "A",
    fullChainId: "cardano-preview",
    accountIndex: 0,
  };
  const records = [
    "pending_unknown",
    "accepted",
    "unknown",
    "confirmed",
    "rejected_before_dispatch",
  ].map((status, index) => ({
    status,
    intent: {
      txId: index.toString().repeat(64),
      owner,
      createdAt: 1,
      summary: {
        amount: "1",
        fee: "2",
        to: "other",
        selectedAccountAddress: "own",
      },
    },
  }));
  const projected = projectCapturedReceipts(
    [
      ...records,
      {
        ...records[0],
        intent: {
          ...records[0].intent,
          owner: { ...owner, fullChainId: "cardano-preprod" },
        },
      },
      {
        ...records[0],
        intent: { ...records[0].intent, owner: { ...owner, vaultId: "B" } },
      },
      {
        ...records[0],
        intent: { ...records[0].intent, owner: { ...owner, accountIndex: 1 } },
      },
    ] as any,
    owner
  );
  expect(projected.map((item) => item.status)).toEqual([
    "pending",
    "pending",
    "unknown",
    "confirmed",
    "failed",
  ]);
  expect(projected.map((item) => item.receiptStatus)).toEqual(
    records.map((r) => r.status)
  );
});

beforeEach(() => resolve.mockReset());
test("C1 one complete snapshot prevents a second partial lookup from inventing native receipt", async () => {
  const input = {
    address: "own",
    value: { coins: BigInt(100), assets: new Map([["token", BigInt(10)]]) },
  };
  resolve.mockResolvedValueOnce([input]).mockResolvedValueOnce([]);
  const item = await projectHistoryTransaction(
    {
      id: "ab".repeat(32),
      body: {
        inputs: [{}],
        outputs: [
          {
            address: "own",
            value: {
              coins: BigInt(90),
              assets: new Map([["token", BigInt(10)]]),
            },
          },
        ],
        fee: BigInt(10),
      },
    },
    {},
    {},
    ["own"],
    "cardano-preview"
  );
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(item).toMatchObject({
    isDegraded: false,
    direction: "self",
    amount: "0",
    fromAddresses: ["own"],
  });
  expect(item.assets).toBeUndefined();
});
test("C1 partial first snapshot omits all inferred amounts and assets", async () => {
  resolve.mockResolvedValueOnce([
    { address: "own", value: { coins: BigInt(100) } },
  ]);
  const item = await projectHistoryTransaction(
    {
      id: "ab".repeat(32),
      body: {
        inputs: [{}, {}],
        outputs: [
          {
            address: "own",
            value: {
              coins: BigInt(90),
              assets: new Map([["token", BigInt(10)]]),
            },
          },
        ],
        fee: BigInt(10),
      },
    },
    {},
    {},
    ["own"],
    "cardano-preview"
  );
  expect(item.isDegraded).toBe(true);
  expect(item.amount).toBeUndefined();
  expect(item.assets).toBeUndefined();
  expect(resolve).toHaveBeenCalledTimes(1);
});
it.each([
  ["sent", "own", "other", "100", "90", "90"],
  ["received", "other", "own", "100", "40", "40"],
  ["self", "own", "own", "100", "90", "0"],
])(
  "C1 positive %s uses one ADA snapshot",
  async (direction, from, to, input, output, amount) => {
    resolve.mockResolvedValueOnce([
      { address: from, value: { coins: BigInt(input) } },
    ]);
    const item = await projectHistoryTransaction(
      {
        id: "ab".repeat(32),
        body: {
          inputs: [{}],
          outputs: [{ address: to, value: { coins: BigInt(output) } }],
          fee: BigInt(10),
        },
      },
      {},
      {},
      ["own"],
      "cardano-preview"
    );
    expect(item).toMatchObject({ direction, amount, isDegraded: false });
    expect(resolve).toHaveBeenCalledTimes(1);
  }
);
