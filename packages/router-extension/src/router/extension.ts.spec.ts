/**
 * ExtensionRouter message processing + diagnostic safety.
 *
 * Covers the real ExtensionRouter contract:
 *   - success results resolve to { return: ... } with protocol-compatible
 *     serialization (Uint8Array -> __uint8array__<hex>);
 *   - KeplrError / EthereumProviderRpcError / plain Error / null rejections
 *     resolve to their exact error envelopes;
 *   - the diagnostic log line is the STATIC LITERAL "Failed to process
 *     router message" — hostile `type` getters and hostile error objects
 *     prove the logger never inspects message or error values (access
 *     counters recorded at log-fire time);
 *   - port and receiverRouterId filtering drops foreign messages without
 *     invoking any handler.
 */
import {
  EthereumProviderRpcError,
  KeplrError,
  Message,
} from "@keplr-wallet/router";
import { ExtensionRouter } from ".";

const DAPP_URL = "https://dapp.example/page";
const PORT = "app";

abstract class TestMsg<R> extends Message<R> {
  validateBasic(): void {}

  override approveExternal(): boolean {
    return true;
  }
}

class OkMsg extends TestMsg<{ ok: boolean }> {
  static type(): string {
    return "test-ok";
  }

  constructor(public readonly ok: boolean = true) {
    super();
  }

  route(): string {
    return "test-ok";
  }

  type(): string {
    return OkMsg.type();
  }
}

class BytesMsg extends TestMsg<{ bytes: Uint8Array }> {
  static type(): string {
    return "test-bytes";
  }

  route(): string {
    return "test-bytes";
  }

  type(): string {
    return BytesMsg.type();
  }
}

class BoomPlainMsg extends TestMsg<never> {
  static type(): string {
    return "test-boom-plain";
  }

  route(): string {
    return "test-boom-plain";
  }

  type(): string {
    return BoomPlainMsg.type();
  }
}

class BoomKeplrMsg extends TestMsg<never> {
  static type(): string {
    return "test-boom-keplr";
  }

  route(): string {
    return "test-boom-keplr";
  }

  type(): string {
    return BoomKeplrMsg.type();
  }
}

class BoomEvmMsg extends TestMsg<never> {
  static type(): string {
    return "test-boom-evm";
  }

  route(): string {
    return "test-boom-evm";
  }

  type(): string {
    return BoomEvmMsg.type();
  }
}

class BoomNullMsg extends TestMsg<never> {
  static type(): string {
    return "test-boom-null";
  }

  route(): string {
    return "test-boom-null";
  }

  type(): string {
    return BoomNullMsg.type();
  }
}

class BoomHostileMsg extends TestMsg<never> {
  static type(): string {
    return "test-boom-hostile";
  }

  route(): string {
    return "test-boom-hostile";
  }

  type(): string {
    return BoomHostileMsg.type();
  }
}

let hostileAccesses: string[] = [];
const makeHostile = (): Record<string, unknown> => {
  hostileAccesses = [];
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, "message", {
    get() {
      hostileAccesses.push("message");
      throw new Error("hostile message getter");
    },
  });
  Object.defineProperty(hostile, "toString", {
    value() {
      hostileAccesses.push("toString");
      return "hostile toString";
    },
  });
  return hostile;
};

class TestRouter extends ExtensionRouter {
  constructor() {
    super((sender) => ({
      sender,
      isInternalMsg: true,
      requestInteraction: () => new Promise<never>(() => {}),
    }));
  }

  protected override attachHandler(): void {}

  protected override detachHandler(): void {}

  handle(message: unknown, sender: unknown): Promise<unknown> {
    return this.onMessageHandler(
      message as never,
      sender as never
    ) as Promise<unknown>;
  }

  dispatch(message: unknown, sender: unknown): Promise<unknown> | undefined {
    return this.onMessage(message as never, sender as never) as
      | Promise<unknown>
      | undefined;
  }
}

const sender = { id: "external-page", url: DAPP_URL };
const raw = (type: string, extra: Record<string, unknown> = {}) => ({
  port: PORT,
  type,
  msg: extra,
});

let router: TestRouter;
let okHandlerCalls = 0;
let logSpy: jest.SpyInstance;

beforeEach(() => {
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
});

beforeAll(async () => {
  router = new TestRouter();
  router.registerMessage(OkMsg);
  router.registerMessage(BytesMsg);
  router.registerMessage(BoomPlainMsg);
  router.registerMessage(BoomKeplrMsg);
  router.registerMessage(BoomEvmMsg);
  router.registerMessage(BoomNullMsg);
  router.registerMessage(BoomHostileMsg);
  router.addHandler("test-ok", async () => {
    okHandlerCalls += 1;
    return { ok: true };
  });
  router.addHandler("test-bytes", async () => ({
    bytes: new Uint8Array([1, 2]),
  }));
  router.addHandler("test-boom-plain", () => {
    throw new Error("plain boom");
  });
  router.addHandler("test-boom-keplr", () => {
    throw new KeplrError("keyring", 270, "chain id not set");
  });
  router.addHandler("test-boom-evm", () => {
    throw new EthereumProviderRpcError(4001, "User Rejected Request", {
      reason: "user-rejected",
    });
  });
  router.addHandler("test-boom-null", () => {
    throw null;
  });
  router.addHandler("test-boom-hostile", () => {
    throw makeHostile();
  });
  await router.listen(PORT);
});

describe("ExtensionRouter processing", () => {
  it("success resolves to { return: ... } without any diagnostic log", async () => {
    const result = await router.handle(raw("test-ok", { ok: true }), sender);
    expect(result).toEqual({ return: { ok: true } });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("Uint8Array results serialize to the __uint8array__ protocol form", async () => {
    const result = await router.handle(raw("test-bytes"), sender);
    expect(result).toEqual({
      return: { bytes: "__uint8array__0102" },
    });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("plain Error resolves to a string envelope with one static diagnostic log", async () => {
    const result = await router.handle(raw("test-boom-plain"), sender);
    expect(result).toEqual({ error: "plain boom" });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("KeplrError resolves to the module envelope", async () => {
    const result = await router.handle(raw("test-boom-keplr"), sender);
    expect(result).toEqual({
      error: {
        code: 270,
        module: "keyring",
        message: "chain id not set",
      },
    });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("EthereumProviderRpcError resolves to the code/message/data envelope", async () => {
    const result = await router.handle(raw("test-boom-evm"), sender);
    expect(result).toEqual({
      error: {
        code: 4001,
        message: "User Rejected Request",
        data: { reason: "user-rejected" },
      },
    });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("thrown null resolves to the documented null envelope", async () => {
    const result = await router.handle(raw("test-boom-null"), sender);
    expect(result).toEqual({ error: "Unknown error, and error is null" });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("raw null message resolves to a safe string envelope", async () => {
    const result = (await router.handle(null, sender)) as {
      error: unknown;
    };
    expect(typeof result.error).toBe("string");
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("hostile unregistered type: the type getter is read exactly once (never by the logger) and the diagnostic stays static", async () => {
    let typeAccesses = 0;
    const hostileRaw = {
      port: PORT,
      get type() {
        typeAccesses += 1;
        return "test-secret-type";
      },
      msg: { origin: "https://dapp.example" },
    };
    const result = await router.handle(hostileRaw, sender);
    expect(result).toEqual({
      error: "Unregistered msg type test-secret-type",
    });
    expect(typeAccesses).toBe(1);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
  });

  it("hostile error object: the diagnostic fires with zero hostile accesses before the envelope attempt fails", async () => {
    let accessesAtLog: string[] = ["tainted"];
    logSpy.mockImplementation(() => {
      accessesAtLog = [...hostileAccesses];
    });
    await expect(
      router.handle(raw("test-boom-hostile"), sender)
    ).rejects.toThrow("hostile message getter");
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("Failed to process router message");
    expect(accessesAtLog).toEqual([]);
    expect(hostileAccesses).toEqual(["message"]);
  });

  it("foreign port is ignored without invoking any handler", async () => {
    okHandlerCalls = 0;
    const result = router.dispatch(
      { port: "other", type: "test-ok", msg: { ok: true } },
      sender
    );
    expect(result).toBeUndefined();
    expect(okHandlerCalls).toBe(0);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("mismatched receiverRouterId is ignored without invoking any handler", async () => {
    okHandlerCalls = 0;
    const result = router.dispatch(
      {
        port: PORT,
        type: "test-ok",
        msg: { ok: true, routerMeta: { receiverRouterId: 999 } },
      },
      sender
    );
    expect(result).toBeUndefined();
    expect(okHandlerCalls).toBe(0);
    expect(logSpy).not.toHaveBeenCalled();
  });
});
