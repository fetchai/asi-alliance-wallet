const { firstValueFrom } = require("rxjs");
const { unlocked, installHttp } = require("./cardano-transaction-fixture.cjs");
const {
  CardanoWalletManager,
  createCardanoRuntimeLease,
} = require("@keplr-wallet/cardano");
const { InMemoryKeyAgent, util } = require("@cardano-sdk/key-management");
const { Cardano, Serialization } = require("@cardano-sdk/core");
const {
  createBlockfrostProviders,
} = require("../../cardano/build/wallet/lib/providers");
let http;
beforeEach(() => {
  http = installHttp();
});
afterEach(async () => {
  expect(http.posts).toEqual([]);
  await http.cleanup();
});
const words = ("abandon ".repeat(23) + "art").split(" ");
async function managerFixture() {
  const f = await unlocked();
  await f.root.cardanoService.ensureReady();
  const manager = f.root.cardanoService.getManager();
  const addresses = await manager.getAddresses();
  await firstValueFrom(manager.getWallet().transactions.history$);
  return {
    ...f,
    manager,
    wallet: manager.getWallet(),
    to: addresses[0].address,
  };
}
test("copied account0 and nonzero public metadata/derivation on all supported chains", async () => {
  const chains = {
    mainnet: Cardano.ChainIds.Mainnet,
    preprod: Cardano.ChainIds.Preprod,
    preview: Cardano.ChainIds.Preview,
    sanchonet: Cardano.ChainIds.Sanchonet,
  };
  for (const accountIndex of [0, 7])
    for (const [network, chain] of Object.entries(chains)) {
      const manager = await CardanoWalletManager.create({
        mnemonicWords: words,
        accountIndex,
        network,
        blockfrostConfig: null,
      });
      try {
        const view = manager.getKeyAgent();
        expect(view.accountIndex).toBe(accountIndex);
        expect(view.chainId).toEqual(chain);
        const address = await view.deriveAddress({ index: 0, type: 0 }, 0);
        expect(address.accountIndex).toBe(accountIndex);
        expect(address.networkId).toBe(chain.networkId);
        expect(await view.derivePublicKey({ index: 0, role: 0 })).toMatch(
          /^[a-f0-9]{64}$/
        );
      } finally {
        manager.dispose();
      }
    }
});
test("own keys/descriptors/prototypes expose only frozen public capability", async () => {
  const { manager } = await managerFixture();
  const view = manager.getKeyAgent();
  expect(Object.getPrototypeOf(view)).toBeNull();
  expect(Object.isFrozen(view)).toBe(true);
  expect(Object.isFrozen(view.chainId)).toBe(true);
  const allowed = [
    "accountIndex",
    "purpose",
    "chainId",
    "extendedAccountPublicKey",
    "deriveAddress",
    "derivePublicKey",
    "signBlob",
    "signCip8Data",
    "signTransaction",
  ];
  expect(Reflect.ownKeys(view).sort()).toEqual(allowed.sort());
  for (const d of Object.values(Object.getOwnPropertyDescriptors(view)))
    expect(d.writable).toBe(false);
  expect(manager.keyAgent).toBeUndefined();
  expect(JSON.stringify(view)).not.toMatch(
    /encrypted|serializable|private|issuer|bip32Ed25519/
  );
});
test("SDK prototype private exports and signing cannot use public view", async () => {
  const { manager } = await managerFixture();
  const view = manager.getKeyAgent();
  await expect(
    InMemoryKeyAgent.prototype.exportRootPrivateKey.call(view)
  ).rejects.toThrow();
  await expect(
    InMemoryKeyAgent.prototype.exportExtendedKeyPair.call(view, [0])
  ).rejects.toThrow();
  await expect(
    InMemoryKeyAgent.prototype.signBlob.call(
      view,
      { index: 0, role: 0 },
      "00".repeat(32)
    )
  ).rejects.toThrow();
  const body = Serialization.TransactionBody.fromCore({
    inputs: [],
    outputs: [],
    fee: 0n,
  });
  await expect(
    InMemoryKeyAgent.prototype.signTransaction.call(
      view,
      body,
      { knownAddresses: [], txInKeyPathMap: {} },
      { additionalKeyPaths: [{ role: 0, index: 0 }] }
    )
  ).rejects.toThrow("authorization required");
});
test("public and retained/bound signing stubs refuse active and revoked ownership", async () => {
  const f = await managerFixture();
  const view = f.manager.getKeyAgent();
  const functions = [
    view.signBlob.bind(view),
    view.signCip8Data,
    view.signTransaction,
  ];
  for (const fn of functions)
    await expect(fn()).rejects.toThrow("authorization required");
  await f.root.cardanoService.dispose();
  for (const fn of functions)
    await expect(fn()).rejects.toThrow(/inactive|disposed|revoked/);
});
test("SDK async adapter built from public view denies and exposes no crypto engine", async () => {
  const { manager } = await managerFixture();
  const async = util.createAsyncKeyAgent(manager.getKeyAgent());
  expect(await async.getBip32Ed25519()).toBeUndefined();
  for (const fn of [async.signBlob, async.signCip8Data, async.signTransaction])
    await expect(fn()).rejects.toThrow("authorization required");
});
test("raw wallet and captured witnesser data signing deny", async () => {
  const { wallet, to } = await managerFixture();
  const props = { payload: "00", signWith: to };
  await expect(wallet.signData(props)).rejects.toThrow(
    "authorization required"
  );
  const retained = wallet.witnesser.signData.bind(wallet.witnesser);
  await expect(retained(props)).rejects.toThrow("authorization required");
});
test("captured SDK builder/witnesser/finalize/helper transaction paths deny", async () => {
  const { manager, wallet, to } = await managerFixture();
  const outcome = await manager.buildSendAdaTxDraftOutcome({
    to,
    amount: "2000000",
  });
  const inspected = await outcome.tx.inspect();
  const transaction = Serialization.Transaction.fromCore({
    body: inspected.body,
    witness: { signatures: new Map() },
  });
  const context = {
    knownAddresses: await manager.getAddresses(),
    txInKeyPathMap: {},
  };
  const retained = wallet.witnesser.witness.bind(wallet.witnesser);
  await expect(outcome.tx.sign()).rejects.toThrow("authorization required");
  await expect(retained(transaction, context)).rejects.toThrow(
    "authorization required"
  );
  await expect(
    manager.finalizeTx({
      tx: { body: inspected.body, hash: transaction.getId() },
    })
  ).rejects.toThrow("authorization required");
  await expect(manager.sendAda({ to, amount: "2000000" })).rejects.toThrow(
    "authorization required"
  );
  const delegation = manager
    .createTxBuilder()
    .addOutput({ address: to, value: { coins: 2000000n } })
    .delegatePortfolio({
      name: "public",
      pools: [{ id: "11".repeat(28), weight: 1 }],
    })
    .build();
  const delegationBody = await delegation.inspect();
  expect(
    delegationBody.body.certificates.some(
      (c) => c.__typename === Cardano.CertificateType.StakeDelegation
    )
  ).toBe(true);
  await expect(delegation.sign()).rejects.toThrow("authorization required");
});
test("standalone provider-unavailable no verifier derives but cannot sign and disposal is permanent", async () => {
  const manager = await CardanoWalletManager.create({
    mnemonicWords: words,
    network: "preview",
    blockfrostConfig: null,
  });
  const view = manager.getKeyAgent();
  expect(await view.derivePublicKey({ index: 0, role: 0 })).toMatch(
    /^[a-f0-9]+$/
  );
  await expect(view.signBlob()).rejects.toThrow("authorization required");
  manager.dispose();
  await expect(view.derivePublicKey({ index: 0, role: 0 })).rejects.toThrow(
    "inactive"
  );
  await expect(view.signBlob()).rejects.toThrow("inactive");
});
test("external lease revocation and manager disposal guard retained derivation", async () => {
  const lease = createCardanoRuntimeLease({
    chainId: "cardano-preview",
    authorityRevision: 1,
    runtimeGeneration: 1,
    authority: {
      getChainId: () => "cardano-preview",
      getRevision: () => 1,
      getRuntimeGeneration: () => 1,
    },
  });
  const manager = await CardanoWalletManager.create({
    mnemonicWords: words,
    network: "preview",
    runtimeLease: lease,
    blockfrostConfig: null,
  });
  const retained = manager.getKeyAgent();
  lease.revoke("public-test");
  await expect(
    retained.deriveAddress({ index: 0, type: 0 }, 0)
  ).rejects.toMatchObject({ code: "cardano_runtime_inactive" });
  await expect(retained.signBlob()).rejects.toMatchObject({
    code: "cardano_runtime_inactive",
  });
  manager.dispose();
});
function providers(rateLimiter) {
  return createBlockfrostProviders({
    blockfrostConfig: {
      projectId: "public",
      baseUrl: "https://provider.invalid/api/v0",
      rateLimiter,
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
}
test("direct tx submit, inherited generic and prototype provider requests deny", async () => {
  const runtime = await managerFixture();
  await expect(
    runtime.manager
      .getChainHistoryProvider()
      .request("tx/submit", { method: "POST", body: Buffer.from("00", "hex") })
  ).rejects.toThrow();
  const p = providers({ schedule: (task) => task() });
  try {
    await expect(
      p.txSubmitProvider.submitTx({ signedTransaction: "00" })
    ).rejects.toThrow("authorization required");
    for (const provider of [
      p.chainHistoryProvider,
      p.utxoProvider,
      p.networkInfoProvider,
    ]) {
      await expect(
        provider.request("tx/submit", {
          method: "POST",
          body: Buffer.from("00", "hex"),
        })
      ).rejects.toThrow();
      const proto = Object.getPrototypeOf(Object.getPrototypeOf(provider));
      await expect(
        proto.request.call(provider, "tx/submit", { method: "POST" })
      ).rejects.toThrow();
    }
  } finally {
    p.dispose();
  }
});
test("aliased endpoint, ambiguous method and body write attempts never POST", async () => {
  const p = providers({ schedule: (task) => task() });
  try {
    for (const endpoint of [
      "/tx/submit",
      "tx/submit?x=1",
      "tx/%73ubmit",
      "blocks/../tx/submit",
      "https://provider.invalid/tx/submit",
      "tx\\submit",
      "TX/SUBMIT",
    ])
      await expect(
        p.chainHistoryProvider.request(endpoint, {
          method: "POST",
          body: new Uint8Array([0]),
        })
      ).rejects.toThrow();
    for (const init of [
      { method: "post" },
      { method: "PUT" },
      { method: "GET", body: "00" },
      { method: "DELETE" },
    ])
      await expect(
        p.networkInfoProvider.request("health", init)
      ).rejects.toThrow();
  } finally {
    p.dispose();
  }
});
test("queued request snapshots mutable init and preserves ordinary GET/HEAD", async () => {
  const queue = [];
  const p = providers({
    schedule: (task) =>
      new Promise((resolve, reject) =>
        queue.push(() => Promise.resolve().then(task).then(resolve, reject))
      ),
  });
  try {
    const init = { method: "GET", headers: { "x-public": "before" } };
    const read = p.networkInfoProvider.request("blocks/latest", init);
    init.method = "POST";
    init.body = "00";
    init.headers["x-public"] = "after";
    await queue.shift()();
    await read;
    const head = p.networkInfoProvider.request("blocks/latest", {
      method: "HEAD",
    });
    await queue.shift()();
    await head;
    expect(
      http.calls.filter((c) => c.path === "blocks/latest").map((c) => c.method)
    ).toEqual(["GET", "HEAD"]);
  } finally {
    p.dispose();
  }
});
