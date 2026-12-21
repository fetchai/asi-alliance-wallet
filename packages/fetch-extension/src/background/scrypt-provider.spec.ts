import scrypt from "scrypt-js";
import { Buffer } from "buffer/";
import { Crypto as LegacyCrypto } from "../../../background/src/keyring/legacy/crypto";
import { queuedScrypt } from "./scrypt-provider";
import * as queue from "./scrypt-queue";

const params = { salt: "00", n: 16, r: 1, p: 1, dklen: 32 };
type Progress = NonNullable<Parameters<typeof scrypt.scrypt>[6]>;
async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("actual installed scrypt matches RFC 7914 vector", async () => {
  const key = await queuedScrypt("", { ...params, salt: "", dklen: 64 });
  expect(Buffer.from(key).toString("hex")).toBe(
    "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442" +
      "fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906"
  );
  key.fill(0);
});

test("actual legacy keystore encrypt/decrypt and wrong password use adapter", async () => {
  if (!globalThis.crypto?.getRandomValues) {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      value: require("crypto").webcrypto,
    });
  }
  const crypto = { scrypt: queuedScrypt };
  const store = await LegacyCrypto.encrypt(
    crypto,
    "scrypt",
    "mnemonic",
    "public synthetic legacy payload",
    "synthetic password",
    {}
  );
  const plaintext = await LegacyCrypto.decrypt(
    crypto,
    store,
    "synthetic password"
  );
  expect(Buffer.from(plaintext).toString()).toBe(
    "public synthetic legacy payload"
  );
  plaintext.fill(0);
  await expect(LegacyCrypto.decrypt(crypto, store, "wrong")).rejects.toThrow();
}, 30_000);

test("provider starts serially and wipes its input buffers", async () => {
  const inputs: Array<{
    password: ArrayLike<number>;
    salt: ArrayLike<number>;
  }> = [];
  const finish: Array<(key: Uint8Array) => void> = [];
  const spy = jest
    .spyOn(scrypt, "scrypt")
    .mockImplementation((password, salt) => {
      inputs.push({ password, salt });
      return new Promise((resolve) => finish.push(resolve));
    });
  const a = queuedScrypt("first", params);
  const b = queuedScrypt("second", params);
  expect(spy).toHaveBeenCalledTimes(1);
  finish[0](new Uint8Array([1]));
  await expect(a).resolves.toEqual(new Uint8Array([1]));
  await flush();
  expect(spy).toHaveBeenCalledTimes(2);
  expect(Array.from(inputs[0].password).every((v) => v === 0)).toBe(true);
  expect(Array.from(inputs[0].salt).every((v) => v === 0)).toBe(true);
  finish[1](new Uint8Array([2]));
  await expect(b).resolves.toEqual(new Uint8Array([2]));
});

test("provider rejection wipes inputs and releases next job", async () => {
  let input!: ArrayLike<number>;
  const failure = new Error("synthetic provider failure");
  jest.spyOn(scrypt, "scrypt").mockImplementationOnce((password) => {
    input = password;
    return Promise.reject(failure);
  });
  await expect(queuedScrypt("input", params)).rejects.toBe(failure);
  expect(Array.from(input).every((v) => v === 0)).toBe(true);
  await expect(queuedScrypt("", params)).resolves.toHaveLength(32);
});

test("provider progress refreshes the queue watchdog", async () => {
  jest.useFakeTimers();
  let progress!: Progress;
  let finish!: (key: Uint8Array) => void;
  jest
    .spyOn(scrypt, "scrypt")
    .mockImplementation((_a, _b, _n, _r, _p, _d, cb) => {
      if (!cb) throw new Error("Expected progress callback");
      progress = cb;
      return new Promise((resolve) => (finish = resolve));
    });
  const result = queuedScrypt("input", params);
  for (let i = 0; i < 3; i++) {
    jest.advanceTimersByTime(queue.SCRYPT_INACTIVITY_TIMEOUT_MS - 1);
    expect(progress(i / 3)).toBe(false);
  }
  finish(new Uint8Array([3]));
  await expect(result).resolves.toEqual(new Uint8Array([3]));
});

test("timeout rejects waiters, cancels callback and wipes late key without publishing", async () => {
  jest.useFakeTimers();
  let progress!: Progress;
  let finish!: (key: Uint8Array) => void;
  let input!: ArrayLike<number>;
  const spy = jest
    .spyOn(scrypt, "scrypt")
    .mockImplementation((password, _b, _n, _r, _p, _d, cb) => {
      input = password;
      if (!cb) throw new Error("Expected progress callback");
      progress = cb;
      return new Promise((resolve) => (finish = resolve));
    });
  const published = jest.fn();
  const result = queuedScrypt("input", params);
  void result.then(published, () => undefined);
  const timedOut = expect(result).rejects.toBeInstanceOf(
    queue.ScryptInactivityTimeoutError
  );
  const waiting = queuedScrypt("queued", params);
  const waitingFailure = expect(waiting).rejects.toBeInstanceOf(
    queue.ScryptInactivityTimeoutError
  );
  jest.advanceTimersByTime(queue.SCRYPT_INACTIVITY_TIMEOUT_MS);
  await timedOut;
  await waitingFailure;
  expect(progress(0.5)).toBe(true);
  await expect(queuedScrypt("wedged", params)).rejects.toBeInstanceOf(
    queue.ScryptInactivityTimeoutError
  );
  expect(spy).toHaveBeenCalledTimes(1);
  const late = new Uint8Array([7, 8]);
  finish(late);
  await flush();
  expect(late).toEqual(new Uint8Array([0, 0]));
  expect(Array.from(input).every((v) => v === 0)).toBe(true);
  expect(published).not.toHaveBeenCalled();
  spy.mockRestore();
  jest.useRealTimers();
  await expect(queuedScrypt("", params)).resolves.toHaveLength(32);
});

test("installed scrypt acknowledges timeout cancellation on incremental tick", async () => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
  const original = scrypt.scrypt;
  let underlying!: Promise<Uint8Array>;
  let cancelled: unknown;
  let tripped = false;
  jest
    .spyOn(scrypt, "scrypt")
    .mockImplementation((password, salt, n, r, p, dklen, cb) => {
      if (!cb) throw new Error("Expected progress callback");
      underlying = original(password, salt, n, r, p, dklen, (progress) => {
        if (progress > 0 && !tripped) {
          tripped = true;
          jest.advanceTimersByTime(queue.SCRYPT_INACTIVITY_TIMEOUT_MS);
        }
        return cb(progress);
      });
      void underlying.catch((error) => (cancelled = error));
      return underlying;
    });
  await expect(queuedScrypt("", { ...params, n: 4096 })).rejects.toBeInstanceOf(
    queue.ScryptInactivityTimeoutError
  );
  await expect(underlying).rejects.toThrow("cancelled");
  await flush();
  expect(cancelled).toBeInstanceOf(Error);
});

test("preaborted job rejects before calling provider", async () => {
  const spy = jest.spyOn(scrypt, "scrypt");
  jest.spyOn(queue, "runScryptExclusive").mockImplementation(async (run) => {
    const controller = new AbortController();
    controller.abort();
    return run(controller.signal, () => undefined);
  });
  await expect(queuedScrypt("input", params)).rejects.toThrow("aborted");
  expect(spy).not.toHaveBeenCalled();
});
