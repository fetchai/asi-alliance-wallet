/** Request-scoped cache. Epochs protect both success and failure from late writes. */
export type EpochRead<T> = { applied: true; value: T } | { applied: false };
export class SignTicketUiCache {
  private epoch = 0;
  private value: boolean | undefined;
  invalidate(): void {
    this.epoch++;
    this.value = undefined;
  }
  get currentEpoch(): number {
    return this.epoch;
  }
  get valid(): boolean | undefined {
    return this.value;
  }
  async refresh(
    read: () => Promise<boolean>,
    current: () => boolean
  ): Promise<EpochRead<boolean>> {
    const epoch = this.epoch;
    let value = false;
    try {
      value = await read();
    } catch {
      /* Current errors fail closed. */
    }
    if (epoch !== this.epoch || !current()) return { applied: false };
    this.value = value;
    return { applied: true, value };
  }
}
export async function resolveTicketValidWithEpochRetry(
  cache: SignTicketUiCache,
  read: () => Promise<boolean>,
  current: () => boolean,
  attempts = 3
): Promise<boolean> {
  for (let i = 0; i < attempts && current(); i++) {
    const result = await cache.refresh(read, current);
    if (result.applied) return result.value;
  }
  return false;
}
