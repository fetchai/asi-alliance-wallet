import { webcrypto } from "crypto";
import { Env, MessageRequester } from "@keplr-wallet/router";
import { InteractionService } from "./service";
import { SidePanelService } from "../side-panel";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const originalBrowser = (globalThis as any).browser;
const originalCrypto = globalThis.crypto;
beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
});
afterAll(() => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: originalCrypto,
  });
});
afterEach(() => {
  (globalThis as any).browser = originalBrowser;
});
function fixture() {
  const requestInteraction = jest.fn();
  const env = {
    isInternalMsg: true,
    sender: {},
    requestInteraction,
  } as unknown as Env;
  const service = new InteractionService(
    {
      sendMessage: jest.fn(async () => undefined),
    } as unknown as MessageRequester,
    { getIsEnabled: () => false } as SidePanelService
  );
  return { service, env, requestInteraction };
}
function lookup(promise: Promise<{ id: number }>) {
  const getCurrent = jest.fn(() => promise);
  (globalThis as any).browser = {
    windows: { getCurrent },
    tabs: { get: jest.fn() },
  };
  return getCurrent;
}

describe("InteractionService optional broker cancellation", () => {
  it("preabort never starts window lookup or dispatch", async () => {
    const { service, env, requestInteraction } = fixture();
    const getCurrent = lookup(Promise.resolve({ id: 1 }));
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.waitApprove(env, "/a", "a", {}, { signal: controller.signal })
    ).rejects.toThrow("canceled");
    expect(getCurrent).not.toHaveBeenCalled();
    expect(requestInteraction).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject", "never"] as const)(
    "aborts promptly during unresolved lookup; late %s cannot insert or dispatch",
    async (late) => {
      const { service, env, requestInteraction } = fixture();
      const window = deferred<{ id: number }>();
      lookup(window.promise);
      const controller = new AbortController();
      const add = jest.spyOn(controller.signal, "addEventListener");
      const remove = jest.spyOn(controller.signal, "removeEventListener");
      const waiting = service.waitApprove(
        env,
        "/a",
        "a",
        {},
        { signal: controller.signal }
      );
      const result = expect(waiting).rejects.toThrow("canceled");
      controller.abort();
      await result;
      if (late === "resolve") window.resolve({ id: 2 });
      if (late === "reject") window.reject(new Error("late lookup failed"));
      await flush();
      expect(service.getInteractionWaitingDataArray()).toEqual([]);
      expect(requestInteraction).not.toHaveBeenCalled();
      expect(add).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
    }
  );

  it("cleans only its exact ID; unrelated request remains approvable; stale close/approve/reject are harmless", async () => {
    const { service, env, requestInteraction } = fixture();
    const controller = new AbortController();
    const first = service.waitApprove(
      env,
      "/a",
      "a",
      {},
      { signal: controller.signal }
    );
    const firstRejected = expect(first).rejects.toThrow();
    const second = service.waitApprove(env, "/b", "b", {});
    await flush();
    const [a, b] = service.getInteractionWaitingDataArray();
    const close = requestInteraction.mock.calls[0][2].unstableOnClose;
    expect(requestInteraction.mock.calls[0][2]).not.toHaveProperty("signal");
    controller.abort();
    await firstRejected;
    expect(
      service.getInteractionWaitingDataArray().map((item) => item.id)
    ).toEqual([b.id]);
    close();
    service.approve(a.id, "late");
    service.reject(a.id);
    await service.approveV2(a.id, "late");
    await service.rejectV2(a.id);
    service.approve(b.id, "ok");
    await expect(second).resolves.toBe("ok");
  });

  it("no-signal success/rejection preserve response and exact close semantics", async () => {
    const { service, env, requestInteraction } = fixture();
    const first = service.waitApprove(env, "/a", "a", {});
    await flush();
    service.approve(service.getInteractionWaitingDataArray()[0].id, "value");
    await expect(first).resolves.toBe("value");
    const second = service.waitApprove(env, "/b", "b", {});
    const rejected = expect(second).rejects.toThrow("Request rejected");
    await flush();
    requestInteraction.mock.calls[1][2].unstableOnClose();
    await rejected;
  });

  it("V2 cancellation settles queued completion waiters and skips a callback not yet started", async () => {
    const { service, env } = fixture();
    const controller = new AbortController();
    const callback = jest.fn(() => "result");
    const operation = service.waitApproveV2(env, "/a", "a", {}, callback, {
      signal: controller.signal,
    });
    const rejected = expect(operation).rejects.toThrow("canceled");
    await flush();
    const id = service.getInteractionWaitingDataArray()[0].id;
    const approval = service.approveV2(id, "response");
    controller.abort();
    await rejected;
    await approval;
    expect(callback).not.toHaveBeenCalled();
    await service.rejectV2(id);
    expect(service.getInteractionWaitingDataArray()).toEqual([]);
  });

  it("V2 abort after callback starts cannot undo it; duplicate waiters settle after callback", async () => {
    const { service, env } = fixture();
    const controller = new AbortController();
    const callbackResult = deferred<string>();
    const callback = jest.fn(() => callbackResult.promise);
    const operation = service.waitApproveV2(env, "/a", "a", {}, callback, {
      signal: controller.signal,
    });
    await flush();
    const id = service.getInteractionWaitingDataArray()[0].id;
    const approval = service.approveV2(id, "response");
    await flush();
    expect(callback).toHaveBeenCalledWith("response");
    controller.abort();
    const duplicate = service.approveV2(id, "duplicate");
    callbackResult.resolve("committed");
    await expect(operation).resolves.toBe("committed");
    await approval;
    await duplicate;
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("dispatch failure removes exact inserted data and listener", async () => {
    const { service, env, requestInteraction } = fixture();
    const controller = new AbortController();
    const remove = jest.spyOn(controller.signal, "removeEventListener");
    requestInteraction.mockImplementation(() => {
      throw new Error("dispatch failed");
    });
    await expect(
      service.waitApprove(env, "/a", "a", {}, { signal: controller.signal })
    ).rejects.toThrow("dispatch failed");
    expect(service.getInteractionWaitingDataArray()).toEqual([]);
    expect(remove).toHaveBeenCalled();
  });
});

test("late dispatch rejection after cancellation is observed and cannot affect a newer request", async () => {
  const { service, env, requestInteraction } = fixture();
  const dispatch = deferred<void>();
  requestInteraction.mockImplementationOnce(() => dispatch.promise);
  const controller = new AbortController();
  const operation = service.waitApprove(
    env,
    "/a",
    "a",
    {},
    { signal: controller.signal }
  );
  const rejected = expect(operation).rejects.toThrow();
  await flush();
  controller.abort();
  await rejected;
  const newer = service.waitApprove(env, "/b", "b", {});
  await flush();
  const id = service.getInteractionWaitingDataArray()[0].id;
  dispatch.reject(new Error("late dispatch failure"));
  await flush();
  expect(service.getInteractionWaitingDataArray()[0].id).toBe(id);
  service.approve(id, "newer");
  await expect(newer).resolves.toBe("newer");
});
