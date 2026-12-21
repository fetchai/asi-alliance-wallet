import { createRequire } from "module";
import path from "path";
const req = createRequire(
  path.resolve(__dirname, "../../../fetch-extension/package.json")
);
const api: typeof import("../index") = req("@keplr-wallet/background");
const fixture = req(
  path.resolve(__dirname, "../../test/cardano-transaction-fixture.cjs")
);
let http: any;
beforeEach(() => {
  http = fixture.installHttp({ nativeAsset: true });
});
afterEach(async () => {
  expect(http.posts).toEqual([]);
  await http.cleanup();
  await new Promise((r) => setTimeout(r, 250));
});
test("actual SDK/root/router precision-safe ADA/native owner and public JSON only", async () => {
  const f = await fixture.unlocked(),
    dto = await f.send(
      new api.GetCardanoFinancialSnapshotMsg("cardano-preview")
    );
  expect(dto.owner).toMatchObject({
    vaultId: f.id,
    fullChainId: "cardano-preview",
    accountIndex: 0,
  });
  expect(dto.available).toBe("50000000");
  expect(dto.total).toBe("50000000");
  expect(dto.assets).toEqual([
    expect.objectContaining({
      assetId: "ff".repeat(28) + "aa",
      quantity: "10",
    }),
  ]);
  expect(JSON.parse(JSON.stringify(dto))).toEqual(dto);
  const text = JSON.stringify(dto);
  for (const secret of [
    "abandon",
    fixture.password,
    "public-synthetic-project",
    "privateKey",
    "mnemonic",
  ])
    expect(text).not.toContain(secret);
  expect(http.unknown).toEqual([]);
  await expect(
    f.send(new api.GetCardanoFinancialSnapshotMsg("cardano-mainnet"))
  ).rejects.toThrow();
});
test("lock revokes actual SDK initialization before publication", async () => {
  const f = await fixture.unlocked(),
    gate = http.pauseAt("genesis");
  const pending = f.send(
    new api.GetCardanoFinancialSnapshotMsg("cardano-preview")
  );
  const observed = pending.then(
    () => "published",
    () => "revoked"
  );
  await gate.entered;
  await f.send(new api.LockKeyRingMsg());
  gate.release();
  expect(await observed).toBe("revoked");
});
test("config generation revokes old manager and fresh result has current identity", async () => {
  const f = await fixture.unlocked();
  const before = await f.send(
    new api.GetCardanoFinancialSnapshotMsg("cardano-preview")
  );
  await f.send(
    new api.SetBlockfrostCredentialsMsg(
      "cardano-preview",
      "preview",
      true,
      "public-financial-read",
      true
    )
  );
  const after = await f.send(
    new api.GetCardanoFinancialSnapshotMsg("cardano-preview")
  );
  expect(after.owner.configGeneration).toBeGreaterThan(
    before.owner.configGeneration
  );
  expect(after.owner.runtimeGeneration).toBeGreaterThan(
    before.owner.runtimeGeneration
  );
});
