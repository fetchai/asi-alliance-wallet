import { formatErrorForLog } from "./safe-error";

const safe = {
  name: "OperationError",
  message: "Operation failed",
  operation: "phishing-list-fetch",
};

test.each([
  "password mnemonic privateKey seed serialized runtimeSessionId unlockSessionId draft",
  new Error(
    "password mnemonic privateKey seed serialized runtimeSessionId unlockSessionId draft"
  ),
  { nested: { mnemonic: "secret" }, cause: new Error("secret") },
  null,
  undefined,
  123,
  Symbol("secret"),
])("ignores arbitrary diagnostic value %#", (value) => {
  expect(formatErrorForLog(value, "phishing-list-fetch")).toEqual(safe);
});

test("never reads getters, proxies, stringifiers or cycles", () => {
  const trap = jest.fn(() => {
    throw new Error("must not execute");
  });
  const getters = Object.defineProperties(
    {},
    {
      name: { get: trap },
      message: { get: trap },
      nested: { get: trap },
    }
  );
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  const proxy = new Proxy(
    {},
    { get: trap, ownKeys: trap, getPrototypeOf: trap }
  );
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  for (const error of [
    getters,
    cyclic,
    proxy,
    revocable.proxy,
    { toString: trap },
  ]) {
    expect(formatErrorForLog(error, "phishing-list-fetch")).toEqual(safe);
  }
  expect(trap).not.toHaveBeenCalled();
});

test("only static operation labels are emitted even for hostile context", () => {
  const trap = jest.fn(() => {
    throw new Error("must not execute");
  });
  const hostile = new Proxy({}, { get: trap, ownKeys: trap });
  // Runtime callers can violate TypeScript types: retain the fail-closed policy.
  for (const operation of [
    "password-secret",
    hostile,
    undefined,
    { nested: "seed-secret" },
  ]) {
    expect(formatErrorForLog("secret", operation as never).operation).toBe(
      "unknown"
    );
  }
  expect(trap).not.toHaveBeenCalled();
});
