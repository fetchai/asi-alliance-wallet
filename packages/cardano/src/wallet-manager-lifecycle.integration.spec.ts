import { createRequire } from "module";
import path from "path";

// Resolve the public package from its actual background consumer. Importing the
// source module here would miss the installed SDK/producer boundary under test.
const publicRequire = createRequire(
  path.resolve(__dirname, "../../background/package.json")
);
const {
  CardanoWalletManager,
  createCardanoRuntimeLease,
}: typeof import("./index") = publicRequire("@keplr-wallet/cardano");
import { BlockfrostChainHistoryProvider } from "@cardano-sdk/cardano-services-client";

// Reuse the controlled public HTTP fixture, never a replacement SDK or manager.
const fixture: {
  installHttp: () => {
    pauseAt: (path: string) => { entered: Promise<void>; release: () => void };
    cleanup: () => Promise<void>;
  };
} = publicRequire(
  path.resolve(
    __dirname,
    "../../background/test/cardano-transaction-fixture.cjs"
  )
);

const words = ("abandon ".repeat(23) + "art").split(" ");
const publicAddress =
  "addr_test1qqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden77z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rqqpavzj";
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const managers: Awaited<ReturnType<typeof CardanoWalletManager.create>>[] = [];
let http: ReturnType<typeof fixture.installHttp>;
let previousInterval: string | undefined;

function lease(generation: number) {
  return createCardanoRuntimeLease({
    chainId: "cardano-preview",
    authorityRevision: generation,
    runtimeGeneration: generation,
    authority: {
      getChainId: () => "cardano-preview",
      getRevision: () => generation,
      getRuntimeGeneration: () => generation,
    },
  });
}
async function create(generation: number) {
  const runtimeLease = lease(generation);
  const manager = await CardanoWalletManager.create({
    mnemonicWords: words,
    network: "preview",
    runtimeLease,
    blockfrostConfig: {
      baseUrl: "https://provider.invalid/api/v0",
      projectId: "public-lifecycle-fixture",
    },
  });
  managers.push(manager);
  return { manager, runtimeLease };
}

beforeEach(() => {
  previousInterval = process.env["CARDANO_POLL_INTERVAL_MS"];
  // Supported runtime setting and real timers, so observation spans several polls.
  process.env["CARDANO_POLL_INTERVAL_MS"] = "25";
  http = fixture.installHttp();
});
afterEach(async () => {
  for (const manager of managers.splice(0)) manager.dispose();
  await http.cleanup();
  jest.restoreAllMocks();
  if (previousInterval === undefined)
    delete process.env["CARDANO_POLL_INTERVAL_MS"];
  else process.env["CARDANO_POLL_INTERVAL_MS"] = previousInterval;
});

test.each(["genesis", "history"])(
  "actual public manager %s revoke/dispose/release stops provider samples and double disposal is safe",
  async (stage) => {
    // Count provider sample attempts BEFORE its request guard. A fetch-only spy
    // would miss a retained retry source whose network access is correctly denied.
    const samples = jest.spyOn(
      BlockfrostChainHistoryProvider.prototype,
      "transactionsByAddresses"
    );
    const blocked = http.pauseAt(
      stage === "genesis"
        ? "genesis"
        : `addresses/${publicAddress}/transactions`
    );
    const { manager, runtimeLease } = await create(1);
    try {
      await blocked.entered;
      runtimeLease.revoke("public lifecycle test owner change");
      manager.dispose();
      const attemptsAtShutdown = samples.mock.calls.length;
      manager.dispose();
      blocked.release();
      // The SDK retry starts at one second. This also spans the configured poll.
      await wait(1750);
      expect(samples.mock.calls).toHaveLength(attemptsAtShutdown);
      expect(manager.isDisposed()).toBe(true);
      expect(() =>
        runtimeLease.assertActive("financial publication")
      ).toThrow();
    } finally {
      blocked.release();
      manager.dispose();
    }
  },
  20000
);

test("fresh live public manager can read after prior runtime disposal", async () => {
  const old = await create(1);
  expect((await old.manager.getBalance()).utxo.available.coins).toBe(
    BigInt(50000000)
  );
  old.runtimeLease.revoke("replace owner");
  old.manager.dispose();
  old.manager.dispose();
  const current = await create(2);
  expect(current.manager.getRuntimeInstanceId()).not.toBe(
    old.manager.getRuntimeInstanceId()
  );
  const balance = await current.manager.getBalance();
  expect(balance.utxo.available.coins).toBe(BigInt(50000000));
  const addresses = await current.manager.getAddresses();
  expect(addresses).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ address: publicAddress }),
    ])
  );
  expect(current.manager.isDisposed()).toBe(false);
}, 20000);
