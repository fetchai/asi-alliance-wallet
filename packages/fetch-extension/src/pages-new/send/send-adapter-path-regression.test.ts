import { CardanoSendAdapter } from "@keplr-wallet/stores/build/cardano/send-adapter";
import {
  BuildSendAdaTxDraftMsg,
  ConfirmSendAdaTxDraftMsg,
  DiscardSendAdaTxDraftMsg,
} from "@keplr-wallet/background/build/cardano/messages";
const currency = {
  coinDenom: "tADA",
  coinMinimalDenom: "lovelace",
  coinDecimals: 6,
};
describe("Cardano send adapter draft-path regression", () => {
  it("simulate uses build-draft path, surfaces minimum_violation, and discards draft on success", async () => {
    const sendMessage = jest
      .fn()
      .mockResolvedValueOnce({
        kind: "minimum_violation",
        minimumOutputLovelace: "970000",
        coinMissingLovelace: "969999",
      })
      .mockResolvedValueOnce({
        kind: "draft",
        draftId: "a".repeat(32),
        summary: { fee: "123" },
      })
      .mockResolvedValueOnce(undefined);
    const adapter = new CardanoSendAdapter(
      { sendMessage } as any,
      "cardano-preview"
    );
    expect(() =>
      adapter.makeSendTokenTx("0.0000001", currency, "recipient")
    ).toThrow("precision");
    expect(sendMessage).not.toHaveBeenCalled();
    const tx = adapter.makeSendTokenTx("0.000001", currency, "recipient")!;
    await expect(tx.simulate()).rejects.toThrow(
      "Minimum required is 0.97 tADA"
    );
    expect(await tx.simulate()).toEqual({ gasUsed: 123 });
    expect(sendMessage.mock.calls[0][1]).toBeInstanceOf(BuildSendAdaTxDraftMsg);
    expect(sendMessage.mock.calls[2][1]).toBeInstanceOf(
      DiscardSendAdaTxDraftMsg
    );
    expect(sendMessage.mock.calls[2][1].draftId).toBe("a".repeat(32));
  });
  it("keeps 1 lovelace parity path draft-based without allowZeroForMinimumCheck", async () => {
    const sendMessage = jest.fn().mockResolvedValue({
      kind: "minimum_violation",
      minimumOutputLovelace: "970000",
      coinMissingLovelace: "969999",
    });
    const tx = new CardanoSendAdapter(
      { sendMessage } as any,
      "cardano-preview"
    ).makeSendTokenTx("0.000001", currency, "recipient")!;
    await expect(tx.simulate()).rejects.toThrow(
      "Minimum required is 0.97 tADA"
    );
    expect(sendMessage.mock.calls[0][1].amount).toBe("1");
    expect(sendMessage.mock.calls[0][1]).not.toHaveProperty(
      "allowZeroForMinimumCheck"
    );
  });
  it("aborts send on minimum_violation build failure and never calls submit", async () => {
    const sendMessage = jest.fn().mockResolvedValue({
        kind: "minimum_violation",
        minimumOutputLovelace: "970000",
        coinMissingLovelace: "969999",
      }),
      onBroadcastFailed = jest.fn();
    const tx = new CardanoSendAdapter(
      { sendMessage } as any,
      "cardano-preview"
    ).makeSendTokenTx("0.000001", currency, "recipient")!;
    await expect(
      tx.send({} as any, undefined, undefined, { onBroadcastFailed })
    ).rejects.toThrow("Minimum required is 0.97 tADA");
    expect(
      sendMessage.mock.calls.some(
        (c) => c[1] instanceof ConfirmSendAdaTxDraftMsg
      )
    ).toBe(false);
    expect(onBroadcastFailed).toHaveBeenCalledTimes(1);
  });
  it("falls back to generic build error on malformed structured minimum violation", async () => {
    const sendMessage = jest.fn().mockResolvedValue({
      kind: "minimum_violation",
      minimumOutputLovelace: "bad",
      coinMissingLovelace: "1",
    });
    const tx = new CardanoSendAdapter(
      { sendMessage } as any,
      "cardano-preview"
    ).makeSendTokenTx("0.000001", currency, "recipient")!;
    await expect(tx.simulate()).rejects.toThrow("Failed to build transaction");
  });
});

it("actual registered adapter encodes bank payload and preserves send handle callbacks", async () => {
  const { CosmosAccountImpl, defaultCosmosMsgOpts } = await import(
    "@keplr-wallet/stores/build/account/cosmos"
  );
  const { Bech32Address } = await import("@keplr-wallet/cosmos");
  const { MsgSend } = await import(
    "@keplr-wallet/proto-types/cosmos/bank/v1beta1/tx"
  );
  const sender = new Bech32Address(new Uint8Array(20).fill(1)).toBech32(
    "cosmos"
  );
  const recipient = new Bech32Address(new Uint8Array(20).fill(2)).toBech32(
    "cosmos"
  );
  const handlers: any[] = [];
  const base = {
    bech32Address: sender,
    registerMakeSendTokenFn: (f: any) => handlers.push(f),
    registerSendTokenFn: jest.fn(),
  };
  const queries = {
    get: () => ({
      queryBalances: { getQueryBech32Address: () => ({ balances: [] }) },
    }),
  };
  const account = new CosmosAccountImpl(
    base as any,
    {
      getChain: () => ({
        features: [],
        bech32Config: { bech32PrefixAccAddr: "cosmos" },
      }),
    } as any,
    "cosmoshub-4",
    queries as any,
    {} as any,
    defaultCosmosMsgOpts,
    {}
  );
  const send = jest
    .spyOn(account, "sendMsgs")
    .mockImplementation(
      async (_type, _msgs, _memo, _fee, _opts, events: any) => {
        events?.onFulfill?.({ code: 0 });
      }
    );
  const tx = handlers[0](
    "1.234567",
    { coinDenom: "ATOM", coinMinimalDenom: "uatom", coinDecimals: 6 },
    recipient
  );
  const msgs = await tx.msgs();
  expect(msgs.aminoMsgs[0].value).toEqual({
    from_address: sender,
    to_address: recipient,
    amount: [{ denom: "uatom", amount: "1234567" }],
  });
  expect(MsgSend.decode(msgs.protoMsgs[0].value)).toMatchObject({
    fromAddress: sender,
    toAddress: recipient,
    amount: [{ denom: "uatom", amount: "1234567" }],
  });
  const onFulfill = jest.fn();
  await tx.send(
    { amount: [], gas: "100000" },
    "public memo",
    { preferNoSetFee: true },
    { onFulfill }
  );
  expect(send).toHaveBeenCalledWith(
    "send",
    expect.anything(),
    "public memo",
    { amount: [], gas: "100000" },
    { preferNoSetFee: true },
    expect.anything()
  );
  expect(onFulfill).toHaveBeenCalledWith({ code: 0 });
  send.mockRestore();
});
it("actual registered adapter preserves exact native hex amount and send handle", async () => {
  const { EthereumAccountImpl } = await import(
    "@keplr-wallet/stores/build/account/ethereum"
  );
  const handlers: any[] = [];
  const account = new EthereumAccountImpl(
    { registerMakeSendTokenFn: (f: any) => handlers.push(f) } as any,
    {
      getChain: () => ({
        features: ["eth-key-sign", "eth-address-gen"],
        evm: {},
        rpc: "https://provider.invalid",
      }),
    } as any,
    "eip155:1",
    {} as any
  );
  const send = jest
    .spyOn(account, "sendTx")
    .mockImplementation(async (_type, _params, _fee, events: any) => {
      events?.onFulfill?.({ status: 1 });
    });
  const recipient = "0x" + "11".repeat(20);
  const tx = handlers[0](
    "1.000000000000000001",
    { coinDenom: "ETH", coinMinimalDenom: "wei", coinDecimals: 18 },
    recipient
  );
  expect(await tx.msgs()).toEqual({ aminoMsgs: [], protoMsgs: [] });
  const onFulfill = jest.fn();
  await tx.send({ amount: [], gas: "21000" }, undefined, undefined, {
    onFulfill,
  });
  expect(send).toHaveBeenCalledWith(
    "send",
    { to: recipient, value: "0xde0b6b3a7640001" },
    { amount: [], gas: "21000" },
    expect.anything()
  );
  expect(onFulfill).toHaveBeenCalledWith({ status: 1 });
  send.mockRestore();
});
