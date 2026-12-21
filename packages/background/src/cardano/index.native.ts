/**
 * Android/iOS Cardano composition selected by Metro for the extensionless
 * ./cardano and ../cardano entries. It keeps the background root's internal
 * call shape and shared message/vault identity while keeping the Cardano SDK,
 * its runtime supervisor and the Node WASM loader out of the Metro graph.
 */
import type { KVStore } from "@keplr-wallet/common";
import type { Router } from "@keplr-wallet/router";
import type { ChainsService } from "../chains/service";
import type { KeyRingService } from "../keyring/service";
import type { VaultService } from "../vault";
import { IsCardanoReadyMsg } from "./messages";
import { CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE } from "./key-context.native";
import {
  CARDANO_MESSAGE_CLASSES,
  registerCardanoMessages,
} from "./register-messages";

export * from "./vault-adapter";
export * from "./messages";
export * from "./register-messages";

/**
 * Native lifecycle composition only. It owns no SDK runtime, performs no SDK
 * work on dispose and cannot produce a boot-bound Cardano signing owner.
 */
export class CardanoService {
  readonly bootId = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
  private disposed = false;

  constructor(
    _vault: VaultService,
    _keyRing: KeyRingService,
    private readonly chains: ChainsService,
    _runtimeOptions: unknown = {},
    _outgoingStore?: KVStore,
    _historyStore?: KVStore
  ) {}

  /** Required authority hydration still rejects router readiness on failure. */
  async init(): Promise<void> {
    await this.chains.getRuntimeContext();
    if (this.disposed) throw new Error("Cardano service disposed");
  }

  get isIdentityTransitionPending(): boolean {
    return false;
  }

  dispose(): void {
    this.disposed = true;
  }
}

/**
 * Same route and message-class registration as the default entry. Native
 * readiness reports false and every other Cardano route rejects before any
 * network, secret, credential mutation, history or transaction work.
 */
export function initCardano(router: Router, _service: CardanoService): void {
  for (const messageClass of CARDANO_MESSAGE_CLASSES)
    router.registerMessage(messageClass);
  router.addHandler(
    "cardano",
    registerCardanoMessages([
      { messageClasses: [IsCardanoReadyMsg], handle: () => false },
      {
        messageClasses: CARDANO_MESSAGE_CLASSES.filter(
          (messageClass) => messageClass !== IsCardanoReadyMsg
        ),
        handle: () => {
          throw new Error(CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE);
        },
      },
    ])
  );
}
