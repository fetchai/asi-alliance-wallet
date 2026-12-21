import { webcrypto } from "crypto";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
import { CardanoService } from "./service";

// Structural cleanup unit coverage. Real vault/manager/root races live in cardano-root.integration.cjs.
test("removal/session/identity/config subscriptions all detach on service disposal", () => {
  const unsubscribe = [jest.fn(), jest.fn(), jest.fn(), jest.fn()];
  const vault = {
    addSessionTransitionHandler: () => unsubscribe[0],
    addVaultRemovedHandler: () => unsubscribe[1],
  };
  const keyring = { addIdentityTransitionHandler: () => unsubscribe[2] };
  const chains = { subscribeRuntimeContext: () => unsubscribe[3] };
  const service = new CardanoService(
    vault as any,
    keyring as any,
    chains as any
  );
  service.dispose();
  service.dispose();
  for (const disposer of unsubscribe) expect(disposer).toHaveBeenCalledTimes(1);
});
test("undefined/old instance cleanup never detaches current candidate", () => {
  const noop = () => () => undefined;
  const service = new CardanoService(
    { addSessionTransitionHandler: noop, addVaultRemovedHandler: noop } as any,
    { addIdentityTransitionHandler: noop } as any,
    { subscribeRuntimeContext: noop } as any
  );
  const dispose = jest.fn(),
    markDetached = jest.fn();
  (service as any).manager = {
    getRuntimeInstanceId: () => "new",
    dispose,
    markDetached,
  };
  expect(service.disposeRuntimeIfInstance(undefined)).toBe(false);
  expect(service.disposeRuntimeIfInstance("old")).toBe(false);
  expect(dispose).not.toHaveBeenCalled();
  expect(service.disposeRuntimeIfInstance("new")).toBe(true);
  expect(markDetached).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
  service.dispose();
});
