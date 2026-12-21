import { RateLimiter } from "./rate-limiter";

describe("RateLimiter", () => {
  let rateLimiter: RateLimiter;

  beforeEach(() => {
    rateLimiter = new RateLimiter({
      interval: 1000,
      maxRequests: 2,
      timeout: 5000,
    });
  });

  it("should execute requests within rate limit immediately", async () => {
    const startTime = Date.now();

    const results = await Promise.all([
      rateLimiter.add(() => Promise.resolve("request1")),
      rateLimiter.add(() => Promise.resolve("request2")),
    ]);

    const endTime = Date.now();
    const duration = endTime - startTime;

    expect(results).toEqual(["request1", "request2"]);
    expect(duration).toBeLessThan(100); // immediately executed 2 requests
  });

  it("should delay requests that exceed rate limit", async () => {
    const startTime = Date.now();

    // 3 requests (limit is 2)
    const results = await Promise.all([
      rateLimiter.add(() => Promise.resolve("request1")),
      rateLimiter.add(() => Promise.resolve("request2")),
      rateLimiter.add(() => Promise.resolve("request3")), // this request will be delayed
    ]);

    const endTime = Date.now();
    const duration = endTime - startTime;

    expect(results).toEqual(["request1", "request2", "request3"]);
    expect(duration).toBeGreaterThan(900); // approximately 1 second delay
  });

  it("should handle requests in FIFO order", async () => {
    const results: string[] = [];

    // add requests in order
    const firstPromise = rateLimiter.add(() => {
      results.push("first");
      return Promise.resolve("first");
    });

    const secondPromise = rateLimiter.add(() => {
      results.push("second");
      return Promise.resolve("second");
    });

    await Promise.all([firstPromise, secondPromise]);

    // requests should be executed in FIFO order
    expect(results[0]).toBe("first");
    expect(results[1]).toBe("second");
  });

  it("should handle timeout correctly", async () => {
    const rateLimiterWithShortTimeout = new RateLimiter({
      interval: 1000,
      maxRequests: 1,
      timeout: 100, // 100ms timeout
    });

    // use rate limit for the first request
    await rateLimiterWithShortTimeout.add(() => Promise.resolve("first"));

    // second request will be timeout
    await expect(
      rateLimiterWithShortTimeout.add(
        () =>
          new Promise((resolve) => setTimeout(() => resolve("timeout"), 200)),
        { timeout: 100 }
      )
    ).rejects.toThrow("Request timeout");
  });

  it("should handle API errors correctly", async () => {
    const error = new Error("API Error");

    await expect(rateLimiter.add(() => Promise.reject(error))).rejects.toThrow(
      "API Error"
    );
  });

  it("should track queue size correctly", async () => {
    expect(rateLimiter.getQueueSize()).toBe(0);

    // add request to the queue (settled below so no limiter timeout can
    // reject an orphaned promise after this spec file's teardown and be
    // misattributed to another test running in the same jest worker)
    const pendingFirst = rateLimiter.add(
      () => new Promise((resolve) => setTimeout(resolve, 100))
    );
    const pendingSecond = rateLimiter.add(
      () => new Promise((resolve) => setTimeout(resolve, 100))
    );

    expect(rateLimiter.getQueueSize()).toBeGreaterThan(0);

    await Promise.all([pendingFirst, pendingSecond]);
  });

  describe("deadline and queue-identity cases (deterministic, fake timers)", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it("should evict only its own request when watchdogs fire for requests added in the same millisecond", async () => {
      const limiter = new RateLimiter({
        interval: 1000,
        maxRequests: 10,
        timeout: 5000,
      });

      const started: string[] = [];
      let settleFirst: ((value: string) => void) | undefined;

      // all three requests are added at the same fake-clock millisecond,
      // so their addedAt timestamps are identical
      const first = limiter.add(() => {
        started.push("first");
        return new Promise<string>((resolve) => {
          settleFirst = resolve;
        });
      });
      const second = limiter.add(
        () => {
          started.push("second");
          return Promise.resolve("second");
        },
        { timeout: 100 }
      );
      const third = limiter.add(() => {
        started.push("third");
        return Promise.resolve("third");
      });

      // first is running (blocked), second and third wait in the queue
      // with the same enqueue timestamp; when the second request's
      // watchdog fires at its deadline it must splice only itself and
      // leave the identically-timestamped third request queued
      const secondDeadline = expect(second).rejects.toThrow("Request timeout");
      await jest.advanceTimersByTimeAsync(100);
      await secondDeadline;
      expect(started).toEqual(["first"]);
      expect(limiter.getQueueSize()).toBe(1);

      settleFirst?.("first");
      await expect(Promise.all([first, third])).resolves.toEqual([
        "first",
        "third",
      ]);
      expect(started).toEqual(["first", "third"]);
    });

    it("should reject a running request at its deadline and wait for its callback to finish before starting the next one", async () => {
      const limiter = new RateLimiter({
        interval: 1000,
        maxRequests: 10,
        timeout: 200,
      });

      const events: string[] = [];
      let settleFirst: ((value: string) => void) | undefined;

      const first = limiter.add(() => {
        events.push("first-callback-started");
        return new Promise<string>((resolve) => {
          settleFirst = (value: string) => {
            events.push("first-callback-finished");
            resolve(value);
          };
        });
      });
      const second = limiter.add(
        () => {
          events.push("second-callback-started");
          return Promise.resolve("second");
        },
        { timeout: 5000 }
      );

      // the deadline is measured from the moment the request was added,
      // even though it is already running; the queued neighbour must
      // stay in the queue untouched
      const firstDeadline = expect(first).rejects.toThrow("Request timeout");
      await jest.advanceTimersByTimeAsync(200);
      await firstDeadline;
      expect(limiter.getQueueSize()).toBe(1);
      expect(events).toEqual(["first-callback-started"]);

      // the running callback settles only after the deadline, and the
      // next request starts strictly after it finishes
      settleFirst?.("first");
      await expect(second).resolves.toBe("second");

      expect(events).toEqual([
        "first-callback-started",
        "first-callback-finished",
        "second-callback-started",
      ]);
    });

    it("should never execute the callback of a request that times out while waiting in the queue", async () => {
      const limiter = new RateLimiter({
        interval: 1000,
        maxRequests: 10,
        timeout: 5000,
      });

      const started: string[] = [];
      let settleBlocker: ((value: string) => void) | undefined;

      const blocker = limiter.add(() => {
        started.push("blocker");
        return new Promise<string>((resolve) => {
          settleBlocker = resolve;
        });
      });
      const waiting = limiter.add(
        () => {
          started.push("waiting");
          return Promise.resolve("waiting");
        },
        { timeout: 150 }
      );

      // blocker runs, waiting stays in the queue and times out
      const waitingDeadline =
        expect(waiting).rejects.toThrow("Request timeout");
      await jest.advanceTimersByTimeAsync(150);
      await waitingDeadline;
      // the timed-out waiting request's callback was never invoked and
      // only that request was removed
      expect(started).toEqual(["blocker"]);
      expect(limiter.getQueueSize()).toBe(0);

      settleBlocker?.("blocker");
      await expect(blocker).resolves.toBe("blocker");
      expect(started).toEqual(["blocker"]);
    });

    it("should complete the remaining requests normally after running and waiting requests time out", async () => {
      const limiter = new RateLimiter({
        interval: 1000,
        maxRequests: 10,
        timeout: 5000,
      });

      const order: string[] = [];
      let settleSlow: ((value: string) => void) | undefined;

      const slow = limiter.add(
        () => {
          order.push("slow");
          return new Promise<string>((resolve) => {
            settleSlow = resolve;
          });
        },
        { timeout: 100 }
      );
      const doomed = limiter.add(
        () => {
          order.push("doomed");
          return Promise.resolve("doomed");
        },
        { timeout: 150 }
      );
      const first = limiter.add(() => {
        order.push("first");
        return Promise.resolve("first");
      });
      const second = limiter.add(() => {
        order.push("second");
        return Promise.resolve("second");
      });

      const slowDeadline = expect(slow).rejects.toThrow("Request timeout");
      const doomedDeadline = expect(doomed).rejects.toThrow("Request timeout");
      await jest.advanceTimersByTimeAsync(150);

      // slow was already running when its deadline passed; doomed was
      // waiting and got removed before its callback could start
      await slowDeadline;
      await doomedDeadline;

      // the remaining requests keep running in FIFO order with the
      // current rate limits
      settleSlow?.("slow");
      await expect(Promise.all([first, second])).resolves.toEqual([
        "first",
        "second",
      ]);
      expect(order).toEqual(["slow", "first", "second"]);
    });
  });
});
