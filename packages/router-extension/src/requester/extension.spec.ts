/**
 * InExtensionMessageRequester transport semantics.
 *
 * Covers:
 *   - raw transport null/undefined is rejected with "Null result" BEFORE
 *     JSONUint8Array.unwrap is ever called (spy proves no unwrap call);
 *   - falsy successful results (false/0/""/null) and Uint8Array payloads are
 *     preserved through unwrap;
 *   - error envelopes (string / Keplr module / EVM code+data) map back to the
 *     correct error classes;
 *   - transport payloads carry msg.origin and routerMeta.routerId;
 *   - validateBasic failures and transport rejections happen before any
 *     response handling;
 *   - the same raw-null guard semantics on the sendMessageToTab path.
 *
 * Browser/location are node fixtures set and restored by this spec.
 */
import {
  EthereumProviderRpcError,
  JSONUint8Array,
  KeplrError,
  Message,
} from "@keplr-wallet/router";
import { InExtensionMessageRequester } from ".";

const DAPP_ORIGIN = "https://dapp.example";
const ROUTER_ID = 42;
// Capture the real implementation BEFORE any spyOn replaces it; the spy
// must delegate to this saved reference, not to itself (self-reference
// would recurse infinitely once the spy is installed).
const originalUnwrap = JSONUint8Array.unwrap;

class EchoMsg extends Message<{ echo: number }> {
  static type(): string {
    return "test-echo";
  }

  constructor(public readonly echo: number) {
    super();
  }

  validateBasic(): void {
    if (!Number.isInteger(this.echo)) {
      throw new Error("echo not set");
    }
  }

  route(): string {
    return "test-route";
  }

  type(): string {
    return EchoMsg.type();
  }

  override approveExternal(): boolean {
    return true;
  }
}

const locationDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "location"
);
const browserDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "browser"
);
const routerIdDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "keplrExtensionRouterId"
);

beforeAll(() => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: DAPP_ORIGIN },
  });
  (globalThis as any).browser = {
    runtime: { sendMessage: jest.fn() },
    tabs: { sendMessage: jest.fn() },
  };
  globalThis.keplrExtensionRouterId = ROUTER_ID;
});

afterAll(() => {
  if (locationDescriptor) {
    Object.defineProperty(globalThis, "location", locationDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "location");
  }
  if (browserDescriptor) {
    Object.defineProperty(globalThis, "browser", browserDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "browser");
  }
  if (routerIdDescriptor) {
    Object.defineProperty(
      globalThis,
      "keplrExtensionRouterId",
      routerIdDescriptor
    );
  } else {
    Reflect.deleteProperty(globalThis, "keplrExtensionRouterId");
  }
});

beforeEach(() => {
  jest
    .spyOn(JSONUint8Array, "unwrap")
    .mockImplementation(originalUnwrap.bind(JSONUint8Array));
  ((globalThis as any).browser.runtime.sendMessage as jest.Mock).mockReset();
  ((globalThis as any).browser.tabs.sendMessage as jest.Mock).mockReset();
});

afterEach(() => {
  (JSONUint8Array.unwrap as jest.Mock).mockRestore();
});

const unwrapSpy = () => JSONUint8Array.unwrap as unknown as jest.Mock;

const capturedRejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("expected rejection");
    },
    (e: unknown) => e
  );

describe("InExtensionMessageRequester.sendMessage", () => {
  it("raw transport null is rejected with 'Null result' before unwrap", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce(null);
    await expect(requester.sendMessage("app", new EchoMsg(1))).rejects.toThrow(
      "Null result"
    );
    expect(unwrapSpy()).not.toHaveBeenCalled();
  });

  it("raw transport undefined is rejected with 'Null result' before unwrap", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce(undefined);
    await expect(requester.sendMessage("app", new EchoMsg(1))).rejects.toThrow(
      "Null result"
    );
    expect(unwrapSpy()).not.toHaveBeenCalled();
  });

  it("falsy successful result false is preserved", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: false });
    await expect(requester.sendMessage("app", new EchoMsg(1))).resolves.toBe(
      false
    );
  });

  it("falsy successful result 0 is preserved", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: 0 });
    await expect(requester.sendMessage("app", new EchoMsg(1))).resolves.toBe(0);
  });

  it("falsy successful result '' is preserved", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: "" });
    await expect(requester.sendMessage("app", new EchoMsg(1))).resolves.toBe(
      ""
    );
  });

  it("successful result null is preserved", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: null });
    await expect(
      requester.sendMessage("app", new EchoMsg(1))
    ).resolves.toBeNull();
  });

  it("Uint8Array payloads round-trip through the __uint8array__ protocol", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({
      return: { bytes: "__uint8array__00ff" },
    });
    const result = (await requester.sendMessage(
      "app",
      new EchoMsg(1)
    )) as unknown as { bytes: Uint8Array };
    expect(result.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(result.bytes)).toEqual([0, 255]);
  });

  it("string error envelope maps to a plain Error", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValue({ error: "denied by dapp" });
    await expect(requester.sendMessage("app", new EchoMsg(1))).rejects.toThrow(
      "denied by dapp"
    );
    const e = await capturedRejection(
      requester.sendMessage("app", new EchoMsg(1))
    );
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(KeplrError);
    expect(e).not.toBeInstanceOf(EthereumProviderRpcError);
  });

  it("module error envelope maps to KeplrError with module/code/message", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValue({
      error: { module: "keyring", code: 42, message: "module failed" },
    });
    const e = await capturedRejection(
      requester.sendMessage("app", new EchoMsg(1))
    );
    expect(e).toBeInstanceOf(KeplrError);
    const keplr = e as KeplrError;
    expect(keplr.module).toBe("keyring");
    expect(keplr.code).toBe(42);
    expect(keplr.message).toBe("module failed");
  });

  it("code/data error envelope maps to EthereumProviderRpcError", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValue({
      error: {
        code: 4001,
        message: "User Rejected Request",
        data: { reason: "user-rejected" },
      },
    });
    const e = await capturedRejection(
      requester.sendMessage("app", new EchoMsg(1))
    );
    expect(e).toBeInstanceOf(EthereumProviderRpcError);
    const evm = e as EthereumProviderRpcError;
    expect(evm.code).toBe(4001);
    expect(evm.message).toBe("User Rejected Request");
    expect(evm.data).toEqual({ reason: "user-rejected" });
  });

  it("transport payload carries msg.origin and routerMeta.routerId", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: 0 });
    await requester.sendMessage("app", new EchoMsg(7));
    expect(
      (globalThis as any).browser.runtime.sendMessage
    ).toHaveBeenCalledTimes(1);
    expect(
      (globalThis as any).browser.runtime.sendMessage
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        port: "app",
        type: "test-echo",
        msg: expect.objectContaining({
          echo: 7,
          origin: DAPP_ORIGIN,
          routerMeta: expect.objectContaining({ routerId: ROUTER_ID }),
        }),
      })
    );
  });

  it("validateBasic failure rejects before the transport is called", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockResolvedValueOnce({ return: 0 });
    await expect(
      requester.sendMessage("app", new EchoMsg(NaN))
    ).rejects.toThrow("echo not set");
    expect(
      (globalThis as any).browser.runtime.sendMessage
    ).not.toHaveBeenCalled();
  });

  it("transport rejection propagates unchanged", async () => {
    const requester = new InExtensionMessageRequester();
    (
      (globalThis as any).browser.runtime.sendMessage as jest.Mock
    ).mockRejectedValueOnce(new Error("no extension receiver"));
    await expect(requester.sendMessage("app", new EchoMsg(1))).rejects.toThrow(
      "no extension receiver"
    );
  });
});

describe("InExtensionMessageRequester.sendMessageToTab", () => {
  it("raw tab null is rejected with 'Null result' before unwrap and keeps the tabId", async () => {
    const tabs = (globalThis as any).browser.tabs.sendMessage as jest.Mock;
    tabs.mockResolvedValueOnce(null);
    await expect(
      InExtensionMessageRequester.sendMessageToTab(7, "app", new EchoMsg(1))
    ).rejects.toThrow("Null result");
    expect(unwrapSpy()).not.toHaveBeenCalled();
    expect(tabs).toHaveBeenCalledTimes(1);
    expect(tabs).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ port: "app", type: "test-echo" })
    );
  });

  it("tab falsy success 0 is preserved", async () => {
    const tabs = (globalThis as any).browser.tabs.sendMessage as jest.Mock;
    tabs.mockResolvedValueOnce({ return: 0 });
    await expect(
      InExtensionMessageRequester.sendMessageToTab(7, "app", new EchoMsg(1))
    ).resolves.toBe(0);
  });

  it("tab error envelope maps to a plain Error", async () => {
    const tabs = (globalThis as any).browser.tabs.sendMessage as jest.Mock;
    tabs.mockResolvedValueOnce({ error: "tab denied" });
    await expect(
      InExtensionMessageRequester.sendMessageToTab(7, "app", new EchoMsg(1))
    ).rejects.toThrow("tab denied");
  });
});
