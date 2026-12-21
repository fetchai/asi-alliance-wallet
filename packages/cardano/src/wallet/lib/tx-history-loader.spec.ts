import { CardanoTxHistoryLoader } from "./tx-history-loader";
const tx = (id: string, block: number, slot = block, hash = "hash") =>
  ({ id, index: 0, blockHeader: { blockNo: block, slot, hash } } as any);
test("loader expands whole final block deduplicates and paginates below boundary", async () => {
  const read = jest
    .fn()
    .mockResolvedValueOnce({ pageResults: [tx("AA", 10), tx("bb", 9)] })
    .mockResolvedValueOnce({ pageResults: [tx("bb", 9), tx("cc", 9)] })
    .mockResolvedValueOnce({ pageResults: [tx("dd", 8)] })
    .mockResolvedValueOnce({ pageResults: [tx("dd", 8)] });
  const loader = new CardanoTxHistoryLoader(
    { transactionsByAddresses: read },
    [],
    2
  );
  expect((await loader.refresh()).transactions.map((t) => t.id)).toEqual([
    "AA",
    "bb",
    "cc",
  ]);
  expect(read.mock.calls[1][0].blockRange).toEqual({
    lowerBound: 9,
    upperBound: 9,
  });
  expect((await loader.loadMore()).transactions.map((t) => t.id)).toEqual([
    "AA",
    "bb",
    "cc",
    "dd",
  ]);
  expect(read.mock.calls[2][0].blockRange).toEqual({ upperBound: 8 });
  expect((await loader.loadMore()).mightHaveMore).toBe(false);
  expect(read).toHaveBeenCalledTimes(4);
});
test("refresh preserves older pages only on same-block intersection, resets on reorg", async () => {
  let head = [tx("aa", 10), tx("bb", 9)];
  const read = jest.fn(async (args: any) => ({
    pageResults:
      args.blockRange?.lowerBound !== undefined
        ? head.filter(
            (t) => t.blockHeader.blockNo === args.blockRange.lowerBound
          )
        : head,
  }));
  const loader = new CardanoTxHistoryLoader(
    { transactionsByAddresses: read } as any,
    [],
    2
  );
  await loader.refresh();
  head = [tx("cc", 11), tx("aa", 10)];
  expect((await loader.refresh()).transactions.map((t) => t.id)).toEqual([
    "cc",
    "aa",
    "bb",
  ]);
  head = [tx("dd", 12, 12, "new")];
  expect((await loader.refresh()).transactions.map((t) => t.id)).toEqual([
    "dd",
  ]);
});
test("initial provider rejection is never empty success, retry works and block cache expires", async () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(0);
  const read = jest
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ pageResults: [tx("aa", 1)] });
  const loader = new CardanoTxHistoryLoader(
    { transactionsByAddresses: read },
    []
  );
  await expect(loader.refresh()).rejects.toThrow("offline");
  await loader.refresh();
  await loader.refresh();
  expect(read).toHaveBeenCalledTimes(4);
  now.mockReturnValue(30000);
  await loader.refresh();
  expect(read).toHaveBeenCalledTimes(6);
  now.mockRestore();
});
