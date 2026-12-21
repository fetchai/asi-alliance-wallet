import {
  KeyInfo,
  EnsureCompatibleAccountNetworkMsg,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { repairSelectedCardanoChain } from "./cardano-chain-repair";
const info = (capability?: string): KeyInfo => ({
  id: "A",
  name: "A",
  type: "mnemonic",
  isSelected: true,
  insensitive: capability ? { cardano: { version: 1, capability } } : {},
});
test.each([undefined, "supported"])(
  "unknown/supported %s never forces network change",
  async (capability) => {
    const sendMessage = jest.fn();
    await expect(
      repairSelectedCardanoChain({
        selected: info(capability),
        chainId: "cardano-preview",
        networkRevision: 8,
        cardano: true,
        requester: { sendMessage } as MessageRequester,
        syncNetwork: async () => "applied",
      })
    ).resolves.toBe("unchanged");
    expect(sendMessage).not.toHaveBeenCalled();
  }
);
test("submits exact captured context to authority and waits durable ACK before projection", async () => {
  let resolve!: () => void;
  const ack = new Promise<void>((yes) => {
    resolve = yes;
  });
  const sendMessage = jest.fn((_port: string, _msg: unknown) => ack),
    syncNetwork = jest.fn(async () => "retry-scheduled" as const);
  const result = repairSelectedCardanoChain({
    selected: info("unsupported"),
    chainId: "cardano-preview",
    networkRevision: 8,
    cardano: true,
    requester: { sendMessage } as MessageRequester,
    syncNetwork,
  });
  expect(sendMessage.mock.calls[0][1]).toBeInstanceOf(
    EnsureCompatibleAccountNetworkMsg
  );
  expect(sendMessage.mock.calls[0][1]).toMatchObject({
    vaultId: "A",
    chainId: "cardano-preview",
    networkRevision: 8,
  });
  expect(syncNetwork).not.toHaveBeenCalled();
  resolve();
  await expect(result).resolves.toBe("retry-scheduled");
});
