import { MemoryKVStore } from "@keplr-wallet/common";
import { webcrypto } from "crypto";
import { VaultService } from "../vault";
import {
  BlockfrostCredentialsStore,
  BLOCKFROST_CREDENTIALS_VAULT_TYPE,
  maskBlockfrostProjectId,
} from "./blockfrost-credentials-store";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
describe("vault Blockfrost installation credentials", () => {
  it("serializes concurrent first writes into one network record and isolates networks", async () => {
    const vault = new VaultService(
      new MemoryKVStore("cardano-credentials-unique")
    );
    await vault.init();
    await vault.signUp("public-test-password");
    const store = new BlockfrostCredentialsStore(vault);
    await Promise.all([
      store.savePrefs("preview", { projectId: "key-one", useCustomKey: true }),
      store.savePrefs("preview", { projectId: "key-two", useCustomKey: false }),
    ]);
    await store.savePrefs("preprod", {
      projectId: "key-three",
      useCustomKey: true,
    });
    expect(vault.getVaults(BLOCKFROST_CREDENTIALS_VAULT_TYPE)).toHaveLength(2);
    expect(store.getPrefs("preview")).toEqual({
      projectId: "key-two",
      useCustomKey: false,
    });
    expect(store.getPrefs("preprod")?.projectId).toBe("key-three");
    await store.clearPrefs("preview");
    expect(store.hasPrefs("preview")).toBe(false);
    expect(store.getPrefs("preview")).toBeUndefined();
    expect(store.hasPrefs("preprod")).toBe(true);
  });
  it("roundtrips encrypted preferences through password change and restart; locked metadata excludes key", async () => {
    const kv = new MemoryKVStore("cardano-credentials-password");
    const vault = new VaultService(kv);
    await vault.init();
    await vault.signUp("public-test-password");
    const store = new BlockfrostCredentialsStore(vault);
    await store.savePrefs("preview", {
      projectId: "public-project-12345",
      useCustomKey: true,
    });
    expect(
      JSON.stringify(vault.getVaults(BLOCKFROST_CREDENTIALS_VAULT_TYPE))
    ).not.toContain("public-project");
    await vault.changeUserPassword(
      "public-test-password",
      "public-new-password"
    );
    expect(store.getPrefs("preview")?.projectId).toBe("public-project-12345");
    await vault.lock();
    expect(store.hasPrefs("preview")).toBe(true);
    expect(() => store.getPrefs("preview")).toThrow("cardano_wallet_locked");
    const next = new VaultService(kv);
    await next.init();
    await next.unlock("public-new-password");
    expect(
      new BlockfrostCredentialsStore(next).getPrefs("preview")?.projectId
    ).toBe("public-project-12345");
  });
  it("rejects duplicate/corrupt records and invalid keys; masks source format", async () => {
    const vault = new VaultService(
      new MemoryKVStore("cardano-credentials-invalid")
    );
    await vault.init();
    await vault.signUp("public-password");
    const store = new BlockfrostCredentialsStore(vault);
    await expect(
      store.savePrefs("preview", { projectId: " ", useCustomKey: true })
    ).rejects.toThrow("blockfrost_invalid_project_id");
    await vault.addVault(
      BLOCKFROST_CREDENTIALS_VAULT_TYPE,
      { network: "preview" },
      { projectId: 12, useCustomKey: true }
    );
    expect(() => store.getPrefs("preview")).toThrow("corrupt");
    await vault.addVault(
      BLOCKFROST_CREDENTIALS_VAULT_TYPE,
      { network: "preview" },
      { projectId: "key", useCustomKey: true }
    );
    expect(() => store.hasPrefs("preview")).toThrow("duplicate");
    expect(maskBlockfrostProjectId("abcdefghijklmnop")).toBe("abcd...mnop");
    expect(maskBlockfrostProjectId("short")).toBe("****");
  });
});
