import { getCardanoHandler } from "./handler";
import {
  GetCardanoFinancialSnapshotMsg,
  GetCardanoTxHistoryMsg,
  LoadMoreCardanoTxHistoryMsg,
  GetCardanoTrackedTxStatusMsg,
  GetCardanoSyncStatusMsg,
  GetCardanoProviderStatusMsg,
} from "./messages";
import type { CardanoService } from "./service";
const messages = () => [
  new GetCardanoFinancialSnapshotMsg("cardano-preview"),
  new GetCardanoTxHistoryMsg("cardano-preview"),
  new LoadMoreCardanoTxHistoryMsg("cardano-preview"),
  new GetCardanoTrackedTxStatusMsg("cardano-preview", "ab".repeat(32)),
  new GetCardanoSyncStatusMsg("cardano-preview"),
  new GetCardanoProviderStatusMsg("cardano-preview"),
];
test("all actual new read constructors refuse external requests before service access", () => {
  const service = new Proxy(
    {},
    {
      get: () => {
        throw Error("service accessed");
      },
    }
  ) as CardanoService;
  for (const msg of messages())
    expect(() =>
      getCardanoHandler(service)({ isInternalMsg: false } as any, msg)
    ).toThrow("internal");
});
test("canonical chain/id validation and constructor dispatch refuse spoofed message", () => {
  for (const msg of messages()) expect(() => msg.validateBasic()).not.toThrow();
  expect(() => new GetCardanoTxHistoryMsg("").validateBasic()).toThrow();
  expect(() =>
    new GetCardanoTrackedTxStatusMsg(
      "cardano-preview",
      "../bad"
    ).validateBasic()
  ).toThrow();
  expect(() =>
    getCardanoHandler({} as CardanoService)(
      { isInternalMsg: true } as any,
      {
        type: () => "get-cardano-tx-history",
        chainId: "cardano-preview",
        visible: true,
      } as any
    )
  ).toThrow();
});
