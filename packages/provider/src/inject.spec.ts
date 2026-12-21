import { InjectedKeplr } from "./inject";
import { Keplr } from "./core";
import { MessageRequester } from "@keplr-wallet/router";

function fixture() {
  let receive!: (event: { data: unknown }) => void;
  const sendMessage = jest.fn(
    async (_port: string, _message: { type(): string; route(): string }) => [
      "bitcoin-public-address",
    ]
  );
  const keplr = new Keplr("test", "extension", {
    sendMessage,
  } as MessageRequester);
  const bridge = {
    addMessageListener: jest.fn((fn: (event: { data: unknown }) => void) => {
      receive = fn;
    }),
    removeMessageListener: jest.fn(),
    postMessage: jest.fn(),
  };
  const stop = InjectedKeplr.startProxy(keplr, bridge);
  return {
    bridge,
    sendMessage,
    stop,
    request: async (
      method: "ethereum" | "bitcoin",
      providerMethod: unknown
    ) => {
      await receive({
        data: {
          type: "fetchai:proxy-request-v1",
          id: "exact-request",
          method,
          [method === "ethereum"
            ? "ethereumProviderMethod"
            : "bitcoinProviderMethod"]: providerMethod,
          args: [],
        },
      });
      return bridge.postMessage.mock.calls[
        bridge.postMessage.mock.calls.length - 1
      ]?.[0];
    },
  };
}

describe.each(["ethereum", "bitcoin"] as const)(
  "actual injected %s method boundary",
  (method) => {
    test.each([Symbol("private"), undefined, null, 3, {}, []])(
      "rejects non-string %p before method operations or forwarding",
      async (invalid) => {
        const f = fixture();
        const response = await f.request(method, invalid);
        expect(response).toMatchObject({
          id: "exact-request",
          result: { error: expect.stringContaining("provider method") },
        });
        expect(f.sendMessage).not.toHaveBeenCalled();
        f.stop();
        expect(f.bridge.removeMessageListener).toHaveBeenCalledWith(
          f.bridge.addMessageListener.mock.calls[0][0]
        );
      }
    );
    test("keeps protected and nonfunction methods inaccessible", async () => {
      const f = fixture();
      expect(
        (await f.request(method, "protectedEnableAccess")).result.error
      ).toBe("Rejected");
      expect(
        (await f.request(method, "does-not-exist")).result.error
      ).toContain("not function");
      expect(f.sendMessage).not.toHaveBeenCalled();
      f.stop();
    });
  }
);

test("valid string methods preserve actual provider dispatch and response serialization", async () => {
  const f = fixture();
  expect((await f.request("ethereum", "isConnected")).result.return).toBe(true);
  expect((await f.request("bitcoin", "getAccounts")).result.return).toEqual([
    "bitcoin-public-address",
  ]);
  expect(f.sendMessage.mock.calls).toHaveLength(1);
  const message = f.sendMessage.mock.calls[0][1];
  expect(message.type()).toBe("request-bitcoin-get-accounts");
  expect(message.route()).toBe("keyring-bitcoin");
  f.stop();
});
