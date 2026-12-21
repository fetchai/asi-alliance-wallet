import {
  assertCardanoNetworkMatchesChainId,
  validateBlockfrostProjectId,
} from "./blockfrost-credentials-validation";
import { getCardanoNetworkFromChainId } from "@keplr-wallet/cardano";

describe("blockfrost credentials validation", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("assertCardanoNetworkMatchesChainId rejects mismatch", () => {
    expect(() =>
      assertCardanoNetworkMatchesChainId(
        "cardano-mainnet",
        "preprod",
        getCardanoNetworkFromChainId
      )
    ).toThrow("cardano_network_mismatch");
  });

  it("validateBlockfrostProjectId accepts matching network magic", async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ network_magic: 1 }),
    }) as any;

    await expect(
      validateBlockfrostProjectId("valid-key", "preprod")
    ).resolves.toEqual({ ok: true });
  });

  it("validateBlockfrostProjectId treats unreachable as confirmation flow", async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error("network down"));

    await expect(
      validateBlockfrostProjectId("valid-key", "preprod")
    ).resolves.toEqual({
      ok: false,
      reason: "unreachable",
      requiresConfirmation: true,
    });
  });

  it("validateBlockfrostProjectId flags network mismatch", async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ network_magic: 764824073 }),
    }) as any;

    await expect(
      validateBlockfrostProjectId("valid-key", "preprod")
    ).resolves.toEqual({
      ok: false,
      reason: "network_mismatch",
      requiresConfirmation: true,
    });
  });
  it.each([401, 403])(
    "HTTP %s invalid key is never confirmable",
    async (status) => {
      globalThis.fetch = jest
        .fn()
        .mockResolvedValue({ status, ok: false }) as typeof fetch;
      await expect(
        validateBlockfrostProjectId("public-invalid-key", "preview")
      ).resolves.toEqual({
        ok: false,
        reason: "invalid_key",
        requiresConfirmation: false,
      });
    }
  );
  it("bounds remote validation and sanitizes aborted transport errors", async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn().mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new Error("private request headers"))
          );
        })
    );
    try {
      const pending = validateBlockfrostProjectId("public-key", "preview");
      await jest.advanceTimersByTimeAsync(10001);
      await expect(pending).resolves.toEqual({
        ok: false,
        reason: "unreachable",
        requiresConfirmation: true,
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
