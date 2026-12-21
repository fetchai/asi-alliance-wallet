jest.mock("@keplr-wallet/cardano", () => ({
  getTxInputsValueAndAddress: jest.fn(),
}));
import { getTxInputsValueAndAddress } from "@keplr-wallet/cardano";
import { projectCapturedTransaction } from "./history-summary";
test("hides asset transfers when tx is degraded", async () => {
  (getTxInputsValueAndAddress as jest.Mock).mockRejectedValueOnce(
    new Error("input_resolution_failed")
  );
  const tx = {
    id: "tx_degraded_1",
    body: {
      fee: { coins: "10" },
      outputs: [
        {
          address: "addr_test1self",
          value: { coins: "100", assets: { "policy1.asset1": "5" } },
        },
      ],
      inputs: [{ txId: "missing_input_1", index: 0 }],
    },
  };
  const items = [
    await projectCapturedTransaction(tx, {}, {}, ["addr_test1self"]),
  ];
  expect(items).toHaveLength(1);
  expect(items[0].isDegraded).toBe(true);
  expect(items[0].direction).toBe("unknown");
  expect(items[0].amount).toBe("0");
  expect(items[0].assets).toBeUndefined();
});
test("incomplete input resolution is degraded", async () => {
  (getTxInputsValueAndAddress as jest.Mock).mockResolvedValueOnce([]);
  expect(
    (
      await projectCapturedTransaction(
        { id: "public", body: { inputs: [{}], outputs: [] } },
        {},
        {},
        []
      )
    ).isDegraded
  ).toBe(true);
});
