import {
  slotToTimestampMs,
  timestampResolver,
  projectHistoryTransaction,
} from "./history-projection";
const tx = (slot: unknown) => ({
  id: "a".repeat(64),
  blockHeader: { slot, blockNo: 1 },
  body: { inputs: [], outputs: [], fee: BigInt(10) },
});
test("Preview slot108900309 corrected genesis differs by3542400s", () => {
  expect(1_666_656_000 - 1_663_113_600).toBe(3542400);
  expect(slotToTimestampMs(108900309, "cardano-preview")).toBe(1775556309000);
});
test("explicit preprod fallback", () => {
  expect(slotToTimestampMs(100, "cardano-preprod")).toBe(1654041700000);
});
test("mainnet Shelley transition", () => {
  expect(slotToTimestampMs(4492800, "cardano-mainnet")).toBe(1596059091000);
});
test("unknown chain omitted and warns once", () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  expect(slotToTimestampMs(1, "cardano-unknown-clock")).toBeUndefined();
  expect(slotToTimestampMs(2, "cardano-unknown-clock")).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
test("actual history projection corrected Preview timestamp", async () => {
  expect(
    (
      await projectHistoryTransaction(
        tx(108900309),
        {},
        {},
        [],
        "cardano-preview"
      )
    ).timestamp
  ).toBe(1775556309000);
});
test("maps preprod slot 120985372 to April 20, 2026 UTC", async () => {
  expect(
    (
      await projectHistoryTransaction(
        tx(120985372),
        {},
        {},
        [],
        "cardano-preprod"
      )
    ).timestamp
  ).toBe(Date.parse("2026-04-20T07:02:52.000Z"));
});
const eras = [
  {
    start: { slot: 0, time: new Date(2000000000000) },
    parameters: { slotLength: 1000, epochLength: 86400 },
  },
] as Parameters<typeof timestampResolver>[1];
test("real SDK era calculator is primary", () => {
  expect(timestampResolver("cardano-preprod", eras)(42)).toBe(2000000042000);
});
test("era clock outranks arbitrary timestamp-like transaction field", async () => {
  const input = { ...tx(7), timestamp: "1999-01-01T00:00:00.000Z" };
  expect(
    (
      await projectHistoryTransaction(
        input,
        {},
        {},
        [],
        "cardano-preprod",
        eras
      )
    ).timestamp
  ).toBe(2000000007000);
});
test("invalid slot omitted", async () => {
  const item = await projectHistoryTransaction(
    tx("not-a-slot"),
    {},
    {},
    [],
    "cardano-preview"
  );
  expect(item.slot).toBeUndefined();
  expect(item.timestamp).toBeUndefined();
});
