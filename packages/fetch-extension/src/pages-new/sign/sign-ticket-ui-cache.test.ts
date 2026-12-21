import {
  SignTicketUiCache,
  resolveTicketValidWithEpochRetry,
} from "./sign-ticket-ui-cache";
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};
it.each([true, false])(
  "late %s cannot write after invalidate/post-Issue",
  async (value) => {
    const cache = new SignTicketUiCache(),
      held = deferred<boolean>();
    const read = cache.refresh(
      () => held.promise,
      () => true
    );
    cache.invalidate();
    expect(
      await cache.refresh(
        async () => !value,
        () => true
      )
    ).toEqual({ applied: true, value: !value });
    held.resolve(value);
    expect(await read).toEqual({ applied: false });
    expect(cache.valid).toBe(!value);
  }
);
it("current response applies; owner replacement drops", async () => {
  const cache = new SignTicketUiCache();
  expect(
    await cache.refresh(
      async () => true,
      () => true
    )
  ).toEqual({ applied: true, value: true });
  expect(
    await cache.refresh(
      async () => false,
      () => false
    )
  ).toEqual({ applied: false });
  expect(cache.valid).toBe(true);
});
it("dropped retry differs from authoritative false", async () => {
  const cache = new SignTicketUiCache();
  let count = 0;
  expect(
    await resolveTicketValidWithEpochRetry(
      cache,
      async () => {
        if (++count === 1) cache.invalidate();
        return true;
      },
      () => true
    )
  ).toBe(true);
  expect(count).toBe(2);
  count = 0;
  expect(
    await resolveTicketValidWithEpochRetry(
      cache,
      async () => {
        count++;
        return false;
      },
      () => true
    )
  ).toBe(false);
  expect(count).toBe(1);
});
it("error current fails closed, dropped error retries", async () => {
  const cache = new SignTicketUiCache();
  let count = 0;
  expect(
    await resolveTicketValidWithEpochRetry(
      cache,
      async () => {
        if (++count === 1) {
          cache.invalidate();
          throw Error("late");
        }
        return true;
      },
      () => true
    )
  ).toBe(true);
  expect(count).toBe(2);
  expect(
    await resolveTicketValidWithEpochRetry(
      cache,
      async () => {
        throw Error("current");
      },
      () => true
    )
  ).toBe(false);
});
it("bounded epoch churn exhaustion fails closed", async () => {
  const cache = new SignTicketUiCache();
  const read = jest.fn(async () => {
    cache.invalidate();
    return true;
  });
  expect(await resolveTicketValidWithEpochRetry(cache, read, () => true)).toBe(
    false
  );
  expect(read).toHaveBeenCalledTimes(3);
  expect(cache.valid).toBeUndefined();
});
it("held error cannot erase successor cache", async () => {
  const cache = new SignTicketUiCache(),
    held = deferred<boolean>();
  const read = cache.refresh(
    () => held.promise,
    () => true
  );
  cache.invalidate();
  await cache.refresh(
    async () => true,
    () => true
  );
  held.reject(Error("late"));
  expect(await read).toEqual({ applied: false });
  expect(cache.valid).toBe(true);
});
