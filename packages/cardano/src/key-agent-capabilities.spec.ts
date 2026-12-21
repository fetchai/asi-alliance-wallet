import { createKeyAgentCapabilities } from "./key-agent-capabilities";

function fixture() {
  let active = true;
  let release: (() => void) | undefined;
  const raw = {
    accountIndex: 7,
    purpose: 1852,
    chainId: { networkId: 0, networkMagic: 2 },
    extendedAccountPublicKey: "public",
    serializableData: { encryptedRootPrivateKeyBytes: [1] },
    exportRootPrivateKey: jest.fn(),
    signTransaction: jest.fn(),
    deriveAddress: jest.fn(async () => ({ address: "public-address" })),
    derivePublicKey: jest.fn(async () => "public-key"),
  };
  const assert = jest.fn(() => {
    if (!active) throw new Error("lease revoked");
  });
  const views = createKeyAgentCapabilities(raw, assert);
  return {
    raw,
    assert,
    ...views,
    revoke: () => {
      active = false;
    },
    delay() {
      raw.deriveAddress.mockImplementationOnce(async () => {
        await new Promise<void>((r) => {
          release = r;
        });
        return { address: "late-public" };
      });
    },
    release: () => release!(),
  };
}
test("copied prototype-free metadata has no secret, engine, issuer or raw methods", async () => {
  const f = fixture();
  expect(Object.getPrototypeOf(f.publicView)).toBeNull();
  expect(Object.isFrozen(f.publicView)).toBe(true);
  expect(Object.isFrozen(f.publicView.chainId)).toBe(true);
  expect(Object.keys(f.publicView).sort()).toEqual(
    [
      "accountIndex",
      "chainId",
      "deriveAddress",
      "derivePublicKey",
      "extendedAccountPublicKey",
      "purpose",
      "signBlob",
      "signCip8Data",
      "signTransaction",
    ].sort()
  );
  f.raw.chainId.networkMagic = 99;
  expect(f.publicView.chainId.networkMagic).toBe(2);
  expect(await f.publicView.derivePublicKey({ index: 0, role: 0 })).toBe(
    "public-key"
  );
});
test("all public signing and captured SDK signing deny without verifier", async () => {
  const f = fixture();
  for (const fn of [
    f.publicView.signBlob,
    f.publicView.signCip8Data,
    f.publicView.signTransaction,
    f.sdkView.signBlob,
    f.sdkView.signCip8Data,
    f.sdkView.signTransaction,
  ])
    await expect(fn()).rejects.toThrow("authorization required");
  expect(f.raw.signTransaction).not.toHaveBeenCalled();
  f.revoke();
  await expect(f.publicView.signBlob()).rejects.toThrow("lease revoked");
  await expect(f.sdkView.signTransaction()).rejects.toThrow("lease revoked");
});
test("late derivation checks lease after await", async () => {
  const f = fixture();
  f.delay();
  const pending = f.publicView.deriveAddress({ index: 0, type: 0 }, 0);
  const rejected = expect(pending).rejects.toThrow("lease revoked");
  f.revoke();
  f.release();
  await rejected;
  expect(f.assert).toHaveBeenCalledTimes(2);
});
