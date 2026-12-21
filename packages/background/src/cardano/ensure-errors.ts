export class StaleCardanoRuntimeError extends Error {
  constructor() {
    super("stale_cardano_runtime");
    this.name = "StaleCardanoRuntimeError";
  }
}

export class CardanoRuntimeNotReadyError extends Error {
  constructor(readonly reason = "not_ready") {
    super(`cardano_runtime_not_ready: ${reason}`);
    this.name = "CardanoRuntimeNotReadyError";
  }
}
