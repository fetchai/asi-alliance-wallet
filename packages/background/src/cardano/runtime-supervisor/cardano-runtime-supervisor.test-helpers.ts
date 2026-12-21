import { CardanoRuntimeSupervisor } from "./cardano-runtime-supervisor";
import { CardanoRuntimeOwner, RuntimeCreateContext } from "./types";
export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export function testSupervisor(
  options: { failCreate?: () => void; ready?: boolean } = {}
) {
  const owner: Omit<CardanoRuntimeOwner, "runtimeGeneration"> = {
    bootId: "public-boot",
    vaultId: "public-vault",
    accountIndex: 0,
    fullChainId: "cardano-preview",
    authorityRevision: 1,
    vaultSessionEpoch: 1,
    selectionEpoch: 1,
    configGeneration: 0,
  };
  let attached: string | undefined;
  let ready = false;
  let next = 0;
  const contexts: RuntimeCreateContext[] = [];
  const gates: Promise<void>[] = [];
  const disposed: string[] = [];
  const supervisor = new CardanoRuntimeSupervisor(
    {
      getAttachedInstanceId: () => attached,
      invalidateAdvertisedReadiness: () => {
        ready = false;
      },
      isReady: () => ready,
      disposeRuntimeIfInstance: (id) => {
        if (!id || id !== attached) return false;
        disposed.push(id);
        attached = undefined;
        ready = false;
        return true;
      },
      createAndAttach: async (context) => {
        contexts.push(context);
        options.failCreate?.();
        const id = `instance-${++next}`;
        await (gates.shift() ?? Promise.resolve());
        context.assertStillOwner();
        context.runtimeLease.assertActive();
        attached = id;
        ready = options.ready ?? true;
      },
    },
    () => ({ ...owner })
  );
  return {
    supervisor,
    owner,
    contexts,
    gates,
    disposed,
    attached: () => attached,
  };
}
