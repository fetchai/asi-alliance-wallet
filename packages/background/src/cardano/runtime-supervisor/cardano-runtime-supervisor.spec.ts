import { MutableCardanoRuntimeLease } from "@keplr-wallet/cardano";
import {
  deferred,
  testSupervisor,
} from "./cardano-runtime-supervisor.test-helpers";
import { CardanoRuntimeOwner } from "./types";

describe("one full-owner runtime supervisor", () => {
  test("joins same-owner completion and retained readiness", async () => {
    const t = testSupervisor(),
      gate = deferred();
    t.gates.push(gate.promise);
    const first = t.supervisor.ensureReady(),
      joined = t.supervisor.ensureReady();
    await Promise.resolve();
    expect(t.contexts).toHaveLength(1);
    gate.resolve();
    await Promise.all([first, joined]);
    await t.supervisor.ensureReady();
    expect(t.contexts).toHaveLength(1);
    expect(t.supervisor.isReady()).toBe(true);
  });
  test.each([
    "bootId",
    "vaultId",
    "accountIndex",
    "fullChainId",
    "authorityRevision",
    "vaultSessionEpoch",
    "selectionEpoch",
    "configGeneration",
  ] as const)(
    "rejects stale full-owner component %s even without equality-based coalescing",
    async (field) => {
      const t = testSupervisor(),
        gate = deferred();
      t.gates.push(gate.promise);
      const old = t.supervisor.ensureReady();
      const rejected = expect(old).rejects.toThrow();
      await Promise.resolve();
      const value = t.owner[field];
      (
        t.owner as Record<
          keyof Omit<CardanoRuntimeOwner, "runtimeGeneration">,
          string | number
        >
      )[field] = typeof value === "number" ? value + 1 : value + "-new";
      gate.resolve();
      await rejected;
      expect(t.supervisor.isReady()).toBe(false);
      expect(t.contexts[0].runtimeLease.signal.aborted).toBe(true);
    }
  );
  test("reset revokes pending lease synchronously and preserves physical tail", async () => {
    const t = testSupervisor(),
      gate = deferred();
    t.gates.push(gate.promise);
    const old = t.supervisor.ensureReady();
    const rejected = expect(old).rejects.toThrow();
    await Promise.resolve();
    t.supervisor.invalidate("lock");
    expect(t.contexts[0].runtimeLease.signal.aborted).toBe(true);
    const winner = t.supervisor.ensureReady();
    await Promise.resolve();
    expect(t.contexts).toHaveLength(1);
    gate.resolve();
    await rejected;
    await winner;
    expect(t.contexts).toHaveLength(2);
    expect(t.supervisor.isReady()).toBe(true);
    expect(() => t.contexts[0].runtimeLease.assertActive()).toThrow();
    expect(() => t.contexts[1].runtimeLease.assertActive()).not.toThrow();
  });
  test("attached revocation and dispose are idempotent", async () => {
    const t = testSupervisor();
    await t.supervisor.ensureReady();
    const lease = t.contexts[0].runtimeLease;
    t.supervisor.dispose();
    t.supervisor.dispose();
    expect(t.disposed).toHaveLength(1);
    expect(t.supervisor.isReady()).toBe(false);
    expect(() => lease.assertActive()).toThrow();
    expect(() => t.supervisor.ensureReady()).toThrow();
  });
});

describe("candidate failure regressions", () => {
  test("unavailable host rejects successful ensure and disposes attachment", async () => {
    const t = testSupervisor({ ready: false });
    await expect(t.supervisor.ensureReady()).rejects.toThrow(
      "cardano_runtime_not_ready"
    );
    expect(t.supervisor.isReady()).toBe(false);
    expect(t.contexts[0].runtimeLease.signal.aborted).toBe(true);
    expect(t.attached()).toBeUndefined();
  });
  test("physical create rejection revokes pending lease and retries successfully", async () => {
    let failed = false;
    const t = testSupervisor({
      failCreate: () => {
        if (!failed) {
          failed = true;
          throw new Error("physical create fault");
        }
      },
    });
    await expect(t.supervisor.ensureReady()).rejects.toThrow(
      "physical create fault"
    );
    expect(t.contexts[0].runtimeLease.signal.aborted).toBe(true);
    expect(t.supervisor.isReady()).toBe(false);
    await t.supervisor.ensureReady();
    expect(t.contexts).toHaveLength(2);
    expect(t.supervisor.isReady()).toBe(true);
  });
  test("lease-only inactivity with matching owner maps to stale and recovers", async () => {
    const t = testSupervisor(),
      gate = deferred();
    const before = t.supervisor.captureOwner();
    t.gates.push(gate.promise);
    const flight = t.supervisor.ensureReady();
    const rejected = expect(flight).rejects.toThrow("stale_cardano_runtime");
    await Promise.resolve();
    (t.contexts[0].runtimeLease as MutableCardanoRuntimeLease).revoke(
      "lease-only"
    );
    expect(t.supervisor.captureOwner()).toEqual(before);
    gate.resolve();
    await rejected;
    expect(t.supervisor.isReady()).toBe(false);
    await t.supervisor.ensureReady();
    expect(t.supervisor.isReady()).toBe(true);
  });
});
