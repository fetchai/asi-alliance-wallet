import { MemoryKVStore } from "@keplr-wallet/common";
import { webcrypto } from "crypto";
import { VaultService } from "../vault";
import { RecoveryRequiredError } from "../vault/persistence";
import { BlockfrostCredentialsStore } from "./blockfrost-credentials-store";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
import { BlockfrostCredentialsOperations } from "./blockfrost-credentials-ops";
import {
  SetBlockfrostCredentialsMsg,
  ClearBlockfrostCredentialsMsg,
} from "./messages";
import * as validation from "./blockfrost-credentials-validation";
import { ChainsService } from "../chains/service";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const chains = {
  resolveRegisteredChainFamily: (chainId: string) =>
    chainId === "cardano-preview"
      ? { family: "cardano", network: "preview" }
      : undefined,
  getChainInfoOrThrow: () => ({ rest: "https://public.invalid" }),
  getOriginalEndpoint: () => ({ rest: "https://public.invalid" }),
} as unknown as ChainsService;
async function fixture() {
  const vault = new VaultService(new MemoryKVStore("cardano-credentials-ops"));
  await vault.init();
  await vault.signUp("public-password");
  const store = new BlockfrostCredentialsStore(vault),
    runtime = new BlockfrostCredentialsRuntime(store, chains, vault);
  return {
    vault,
    store,
    runtime,
    ops: new BlockfrostCredentialsOperations(runtime),
  };
}
afterEach(() => jest.restoreAllMocks());
describe("credential operation versions and acknowledgements", () => {
  it("preserves disabled/default/clear and unlocked/locked UX", async () => {
    jest
      .spyOn(validation, "validateBlockfrostProjectId")
      .mockResolvedValue({ ok: true });
    const { ops, store, vault } = await fixture();
    await ops.set(
      new SetBlockfrostCredentialsMsg("cardano-preview", "preview", false)
    );
    expect(store.hasPrefs("preview")).toBe(false);
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        true,
        "public-synthetic-project"
      )
    );
    await ops.set(
      new SetBlockfrostCredentialsMsg("cardano-preview", "preview", false)
    );
    expect(ops.get("cardano-preview", "preview")).toMatchObject({
      useCustomKey: false,
      projectId: "public-synthetic-project",
      maskedProjectId: "publ...ject",
    });
    await vault.lock();
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "public-key"
        )
      )
    ).rejects.toThrow("cardano_wallet_locked");
    expect(ops.get("cardano-preview", "preview")).toEqual({
      locked: true,
      hasCustomKey: true,
      chainId: "cardano-preview",
      network: "preview",
    });
    await expect(
      ops.clear(new ClearBlockfrostCredentialsMsg("cardano-preview", "preview"))
    ).rejects.toThrow("locked");
  });
  it("requires explicit confirmation for mismatch/unreachable; invalid key is always rejected", async () => {
    const mock = jest
      .spyOn(validation, "validateBlockfrostProjectId")
      .mockResolvedValue({
        ok: false,
        reason: "network_mismatch",
        requiresConfirmation: true,
      });
    const { ops, store } = await fixture();
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "public-key"
        )
      )
    ).rejects.toThrow("requires_confirmation");
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        true,
        "public-key",
        true
      )
    );
    expect(store.getPrefs("preview")?.projectId).toBe("public-key");
    mock.mockResolvedValue({
      ok: false,
      reason: "unreachable",
      requiresConfirmation: true,
    });
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        true,
        "offline-public-key",
        true
      )
    );
    expect(store.getPrefs("preview")?.projectId).toBe("offline-public-key");
    mock.mockResolvedValue({
      ok: false,
      reason: "invalid_key",
      requiresConfirmation: false,
    });
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "invalid",
          true
        )
      )
    ).rejects.toThrow("invalid_key");
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg("cardano-preview", "preprod", true, "x")
      )
    ).rejects.toThrow("network_mismatch");
  });
  it.each(["clear", "lock", "endpoint"])(
    "pending validation cannot commit after %s",
    async (transition) => {
      let finish!: (value: { ok: true }) => void;
      jest.spyOn(validation, "validateBlockfrostProjectId").mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const { ops, store, vault, runtime } = await fixture();
      const pending = ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "pending-key"
        )
      );
      if (transition === "clear")
        await ops.clear(
          new ClearBlockfrostCredentialsMsg("cardano-preview", "preview")
        );
      if (transition === "lock") await vault.lock();
      if (transition === "endpoint") runtime.invalidate();
      finish({ ok: true });
      await expect(pending).rejects.toThrow("revoked");
      expect(store.hasPrefs("preview")).toBe(false);
    }
  );
  it("definite failed ack preserves old prefs/generation; unknown ack blocks and revokes", async () => {
    jest
      .spyOn(validation, "validateBlockfrostProjectId")
      .mockResolvedValue({ ok: true });
    const { ops, store, vault, runtime } = await fixture();
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        true,
        "old-public-key"
      )
    );
    const before = runtime.generation;
    const write = jest
      .spyOn(vault, "upsertSensitiveToVault")
      .mockRejectedValue(new Error("private transport detail"));
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "new-public-key"
        )
      )
    ).rejects.toThrow("save_failed");
    expect(runtime.generation).toBe(before);
    expect(store.getPrefs("preview")?.projectId).toBe("old-public-key");
    write.mockRejectedValue(new RecoveryRequiredError());
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg(
          "cardano-preview",
          "preview",
          true,
          "new-public-key"
        )
      )
    ).rejects.toThrow("save_failed");
    expect(runtime.generation).toBeGreaterThan(before);
    expect(() => runtime.captureVersion("cardano-preview")).toThrow(
      "recovery_required"
    );
  });
  it("disabled save validates and enabling without repeated key revalidates; corrupt response is sanitized and explicit replacement repairs", async () => {
    const validate = jest
      .spyOn(validation, "validateBlockfrostProjectId")
      .mockResolvedValue({ ok: true });
    const { ops, store, vault } = await fixture();
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        false,
        "disabled-public-key"
      )
    );
    expect(validate).toHaveBeenCalledTimes(1);
    validate.mockResolvedValue({
      ok: false,
      reason: "unreachable",
      requiresConfirmation: true,
    });
    await expect(
      ops.set(
        new SetBlockfrostCredentialsMsg("cardano-preview", "preview", true)
      )
    ).rejects.toThrow("requires_confirmation");
    expect(validate).toHaveBeenCalledTimes(2);
    validate.mockResolvedValue({ ok: true });
    await ops.set(
      new SetBlockfrostCredentialsMsg("cardano-preview", "preview", true)
    );
    expect(store.getPrefs("preview")).toEqual({
      projectId: "disabled-public-key",
      useCustomKey: true,
    });

    const record = vault.getVaults("cardanoBlockfrostCredentials")[0];
    await vault.upsertSensitiveToVault(
      "cardanoBlockfrostCredentials",
      record.id,
      { projectId: 123 }
    );
    expect(ops.get("cardano-preview", "preview")).toEqual({
      locked: false,
      hasCustomKey: false,
      chainId: "cardano-preview",
      network: "preview",
      useCustomKey: false,
    });
    await ops.set(
      new SetBlockfrostCredentialsMsg(
        "cardano-preview",
        "preview",
        true,
        "replacement-public-key",
        true
      )
    );
    expect(store.getPrefs("preview")?.projectId).toBe("replacement-public-key");
  });
});
