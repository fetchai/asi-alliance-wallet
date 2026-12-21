import { MemoryKVStore } from "@keplr-wallet/common";
import { webcrypto } from "crypto";
import { VaultService } from "../vault";
import { ChainsService } from "../chains/service";
import { BlockfrostCredentialsStore } from "./blockfrost-credentials-store";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
it("resolves builtin/custom/disabled with current endpoint and monotonic revoked versions", async () => {
  const old = process.env["BLOCKFROST_PROJECT_ID_PREVIEW"];
  process.env["BLOCKFROST_PROJECT_ID_PREVIEW"] = "public-builtin";
  try {
    const vault = new VaultService(
      new MemoryKVStore("cardano-credentials-runtime")
    );
    await vault.init();
    await vault.signUp("public-password");
    const store = new BlockfrostCredentialsStore(vault);
    let endpoint = "https://original.invalid";
    const chains = {
      resolveRegisteredChainFamily: () => ({
        family: "cardano",
        network: "preview",
      }),
      getChainInfoOrThrow: () => ({ rest: endpoint }),
      getOriginalEndpoint: () => ({ rest: "https://original.invalid" }),
    } as unknown as ChainsService;
    const runtime = new BlockfrostCredentialsRuntime(store, chains, vault);
    expect(
      runtime.resolve(runtime.captureVersion("cardano-preview"))?.projectId
    ).toBe("public-builtin");
    await store.savePrefs("preview", {
      projectId: "public-custom",
      useCustomKey: true,
    });
    runtime.invalidate();
    expect(
      runtime.resolve(runtime.captureVersion("cardano-preview"))?.projectId
    ).toBe("public-custom");
    const oldVersion = runtime.captureVersion("cardano-preview");
    endpoint = "https://new.invalid/api/v0";
    runtime.invalidate();
    expect(() => runtime.resolve(oldVersion)).toThrow("revoked");
    expect(
      runtime.resolve(runtime.captureVersion("cardano-preview"))?.baseUrl
    ).toBe(endpoint);
    await store.savePrefs("preview", {
      projectId: "public-custom",
      useCustomKey: false,
    });
    runtime.invalidate();
    expect(
      runtime.resolve(runtime.captureVersion("cardano-preview"))?.projectId
    ).toBe("public-builtin");
  } finally {
    if (old === undefined) delete process.env["BLOCKFROST_PROJECT_ID_PREVIEW"];
    else process.env["BLOCKFROST_PROJECT_ID_PREVIEW"] = old;
  }
});
