export interface RateLimiterOptions {
  interval: number;
  maxRequests: number;
  timeout?: number;
}

export interface QueuedRequest<T> {
  fn: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  addedAt: number;
  // true once processQueue has removed the request from the queue and
  // started its callback; a deadline that fires for a started request
  // rejects only the caller and must not touch the queue
  started: boolean;
}

export const DEFAULT_RATE_LIMIT_TIMEOUT = 30000;

export class RateLimiter {
  private queue: QueuedRequest<any>[] = [];
  private processing = false;
  private requestHistory: number[] = [];
  private readonly options: Required<RateLimiterOptions>;

  constructor(options: RateLimiterOptions) {
    this.options = {
      timeout: DEFAULT_RATE_LIMIT_TIMEOUT,
      ...options,
    };
  }

  async add<T>(
    fn: () => Promise<T>,
    options?: { timeout?: number }
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = options?.timeout ?? this.options.timeout;
      const addedAt = Date.now();

      const queuedRequest: QueuedRequest<T> = {
        fn,
        resolve: (value: T) => {
          clearTimeout(timeoutId);
          resolve(value);
        },
        reject: (error: Error) => {
          clearTimeout(timeoutId);
          reject(error);
        },
        addedAt,
        started: false,
      };

      // deadline measured from the moment the request was added; the
      // watchdog removes exactly its own request object (identity, not
      // enqueue timestamp), so requests added in the same millisecond
      // cannot evict each other
      const timeoutId = setTimeout(() => {
        if (!queuedRequest.started) {
          const index = this.queue.indexOf(queuedRequest);
          if (index !== -1) {
            this.queue.splice(index, 1);
          }
        }
        reject(new Error("Request timeout"));
      }, timeout);

      this.queue.push(queuedRequest);

      this.processQueue();
    });
  }

  private async processQueue(): Promise<void> {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;

    while (this.queue.length > 0) {
      // check rate limit
      await this.waitIfNeeded();

      const request = this.queue.shift();
      if (!request) break;

      // the request is running from here on: its deadline watchdog may
      // still reject the caller, but it never modifies the queue, and
      // the loop below keeps awaiting the callback so the next request
      // only starts after this one settles
      request.started = true;

      try {
        // record request before execution
        this.requestHistory.push(Date.now());

        const result = await request.fn();
        request.resolve(result);
      } catch (error) {
        request.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    }

    this.processing = false;
  }

  private async waitIfNeeded(): Promise<void> {
    const now = Date.now();

    // remove expired request history
    this.requestHistory = this.requestHistory.filter(
      (timestamp) => now - timestamp < this.options.interval
    );

    // check rate limit
    if (this.requestHistory.length >= this.options.maxRequests) {
      const oldestRequest = this.requestHistory[0];
      const waitTime = this.options.interval - (now - oldestRequest);

      if (waitTime > 0) {
        await this.delay(waitTime);
      }
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  getQueueSize(): number {
    return this.queue.length;
  }

  getPendingRequests(): number {
    return this.requestHistory.length;
  }
}

export const bitcoinInscriptionsRateLimiter = new RateLimiter({
  interval: 1000,
  maxRequests: 10,
  timeout: 5000,
});
