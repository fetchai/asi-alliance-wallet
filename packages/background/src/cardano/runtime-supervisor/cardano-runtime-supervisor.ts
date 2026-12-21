import {
  createCardanoRuntimeLease,
  MutableCardanoRuntimeLease,
  isCardanoRuntimeInactiveError,
} from "@keplr-wallet/cardano";
import {
  CardanoRuntimeNotReadyError,
  StaleCardanoRuntimeError,
} from "../ensure-errors";
import { CardanoRuntimeHost, CardanoRuntimeOwner } from "./types";

/** One runtime slot and one physical create tail, retained across every revoke. */
export class CardanoRuntimeSupervisor {
  private runtimeGeneration = 0;
  private createTail: Promise<void> = Promise.resolve();
  private inFlight?: { key: string; promise: Promise<void> };
  private lease?: MutableCardanoRuntimeLease;
  private attachedKey?: string;
  private disposed = false;

  constructor(
    private readonly host: CardanoRuntimeHost,
    private readonly readOwner: () => Omit<
      CardanoRuntimeOwner,
      "runtimeGeneration"
    >
  ) {}

  getRuntimeGeneration(): number {
    return this.runtimeGeneration;
  }
  captureOwner(): Readonly<CardanoRuntimeOwner> {
    if (this.disposed) throw new StaleCardanoRuntimeError();
    return Object.freeze({
      ...this.readOwner(),
      runtimeGeneration: this.runtimeGeneration,
    });
  }
  private key(owner: Readonly<CardanoRuntimeOwner>): string {
    return JSON.stringify(owner);
  }
  private assertOwner(owner: Readonly<CardanoRuntimeOwner>): void {
    if (this.key(this.captureOwner()) !== this.key(owner))
      throw new StaleCardanoRuntimeError();
  }
  invalidate(reason: string): void {
    this.lease?.revoke(reason);
    this.lease = undefined;
    this.runtimeGeneration++;
    this.inFlight = undefined;
    this.attachedKey = undefined;
    this.host.invalidateAdvertisedReadiness();
    // Capture and dispose only the old instance. Pending candidates own their own cleanup.
    this.host.disposeRuntimeIfInstance(this.host.getAttachedInstanceId());
  }
  isReady(): boolean {
    try {
      return (
        this.attachedKey === this.key(this.captureOwner()) &&
        this.host.isReady()
      );
    } catch (_) {
      return false;
    }
  }
  ensureReady(): Promise<void> {
    const owner = this.captureOwner();
    const key = this.key(owner);
    if (this.isReady()) return Promise.resolve();
    if (this.inFlight?.key === key) return this.inFlight.promise;
    const run = async () => {
      this.assertOwner(owner);
      const lease = createCardanoRuntimeLease({
        chainId: owner.fullChainId,
        authorityRevision: owner.authorityRevision,
        runtimeGeneration: owner.runtimeGeneration,
        authority: {
          getChainId: () => {
            this.assertOwner(owner);
            return owner.fullChainId;
          },
          getRevision: () => owner.authorityRevision,
          getRuntimeGeneration: () => this.runtimeGeneration,
        },
      });
      this.lease = lease;
      try {
        await this.host.createAndAttach({
          owner,
          runtimeLease: lease,
          assertStillOwner: () => this.assertOwner(owner),
        });
        this.assertOwner(owner);
        lease.assertActive("supervisor.after_attach");
        if (!this.host.isReady()) throw new CardanoRuntimeNotReadyError();
        this.attachedKey = key;
      } catch (error) {
        lease.revoke("create_failed");
        if (this.lease === lease) {
          this.lease = undefined;
          this.attachedKey = undefined;
          this.host.invalidateAdvertisedReadiness();
          this.host.disposeRuntimeIfInstance(this.host.getAttachedInstanceId());
        }
        if (isCardanoRuntimeInactiveError(error))
          throw new StaleCardanoRuntimeError();
        throw error;
      }
    };
    const scheduled = this.createTail.then(run, run);
    this.createTail = scheduled.then(
      () => undefined,
      () => undefined
    );
    const promise = scheduled.finally(() => {
      if (this.inFlight?.promise === promise) this.inFlight = undefined;
    });
    this.inFlight = { key, promise };
    return promise;
  }
  dispose(): void {
    if (this.disposed) return;
    this.invalidate("dispose");
    this.disposed = true;
  }
}
