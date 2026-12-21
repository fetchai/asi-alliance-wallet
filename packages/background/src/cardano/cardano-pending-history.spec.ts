import { projectCapturedReceipts } from "./cardano-pending-history";
import type { OutgoingRecord } from "./outgoing-journal";
const owner = { vaultId: "A", fullChainId: "cardano-preview", accountIndex: 0 };
const assetId = "ff".repeat(28) + "aa";
function record(amount = "0", minAdaForTokens = "1124910"): OutgoingRecord {
  return {
    intent: {
      owner,
      txId: "ab".repeat(32),
      createdAt: 1,
      summary: {
        amount,
        minAdaForTokens,
        fee: "174301",
        selectedAccountAddress: "from",
        to: "to",
        assets: [{ assetId, amount: "9007199254740993" }],
      },
    },
    status: "unknown",
  } as OutgoingRecord;
}
test.each([
  ["2000000", "0", "2000000"],
  ["0", "1124910", "1124910"],
  ["100000", "1024910", "1124910"],
  ["123", "", "123"],
  ["9007199254740993", "9007199254740993", "18014398509481986"],
])("exact %s plus incremental %s", (amount, delta, expected) => {
  const input = [record(amount, delta)],
    before = JSON.stringify(input);
  expect(projectCapturedReceipts(input, owner)[0]).toMatchObject({
    amount: expected,
    fee: "174301",
    status: "unknown",
  });
  expect(JSON.stringify(input)).toBe(before);
});
test.each([
  ["bad", "1"],
  ["1", "-1"],
  ["-1", "0"],
  ["1", "1.5"],
])("malformed isolated %s/%s", (amount, delta) => {
  const rows = projectCapturedReceipts(
    [record(amount, delta), record("3", "2")],
    owner
  );
  expect(rows[0].amount).toBeUndefined();
  expect(rows[0].isDegraded).toBe(true);
  expect(rows[1].amount).toBe("5");
});
test("optional immutable public metadata, raw fallback and owner isolation", () => {
  const input = [record()],
    before = JSON.stringify(input);
  const metadata = new Map([
    [assetId, { tokenMetadata: { name: "Native", ticker: "N", decimals: 6 } }],
  ]);
  const beforeMetadata = JSON.stringify([...metadata]);
  expect(
    projectCapturedReceipts(input, owner, metadata)[0].assets?.[0]
  ).toMatchObject({
    amount: "9007199254740993",
    displayName: "Native",
    ticker: "N",
    decimals: 6,
  });
  expect(
    projectCapturedReceipts(input, owner)[0].assets?.[0].decimals
  ).toBeUndefined();
  expect(projectCapturedReceipts(input, { ...owner, accountIndex: 1 })).toEqual(
    []
  );
  expect(JSON.stringify(input)).toBe(before);
  expect(JSON.stringify([...metadata])).toBe(beforeMetadata);
});
