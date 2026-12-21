process.env.BLOCKFROST_PROJECT_ID_PREVIEW = "public-synthetic-project";
process.env.BLOCKFROST_URL_PREVIEW = "https://provider.invalid/api/v0";
const { webcrypto } = require("node:crypto");
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const { MemoryKVStore } = require("@keplr-wallet/common");
const { Bech32Address } = require("@keplr-wallet/cosmos");
const { init, NewMnemonicKeyMsg } = require("@keplr-wallet/background");
const {
  ExtensionRouter,
  ExtensionGuards,
  InExtensionMessageRequester,
} = require("@keplr-wallet/router-extension");
const words = "abandon ".repeat(23) + "art",
  password = "public-cardano-fixture-password";
const hd = { account: 0, change: 0, addressIndex: 0 };
const currency = {
  coinDenom: "ADA",
  coinMinimalDenom: "lovelace",
  coinDecimals: 6,
};
const chain = (n) => ({
  chainId: `cardano-${n}`,
  chainName: n,
  features: ["cardano"],
  rpc: "https://provider.invalid",
  rest: "https://provider.invalid",
  bip44: { coinType: 1815 },
  bech32Config: Bech32Address.defaultBech32Config("addr"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
});
const roots = [],
  pendingStops = [];
const protocols = {
  min_fee_a: 44,
  min_fee_b: 155381,
  max_block_size: 90112,
  max_tx_size: 16384,
  max_block_header_size: 1100,
  key_deposit: "2000000",
  pool_deposit: "500000000",
  e_max: 18,
  n_opt: 500,
  a0: 0.3,
  rho: 0.003,
  tau: 0.2,
  min_pool_cost: "170000000",
  protocol_major_ver: 8,
  protocol_minor_ver: 0,
  coins_per_utxo_word: "4310",
  cost_models: { PlutusV1: {}, PlutusV2: {} },
  price_mem: 0.0577,
  price_step: 0.0000721,
  max_tx_ex_mem: "14000000",
  max_tx_ex_steps: "10000000000",
  max_block_ex_mem: "62000000",
  max_block_ex_steps: "20000000000",
  max_val_size: "5000",
  collateral_percent: 150,
  max_collateral_inputs: 3,
};
const genesis = {
  active_slots_coefficient: 0.05,
  epoch_length: 86400,
  max_kes_evolutions: 62,
  max_lovelace_supply: "45000000000000000",
  network_magic: 2,
  security_param: 432,
  slot_length: 1,
  slots_per_kes_period: 129600,
  system_start: 1666656000,
  update_quorum: 5,
};
function installHttp({
  acceptSubmit = false,
  observeStops = true,
  nativeAsset = false,
  tokenMetadata = null,
  unknownSubmit = false,
} = {}) {
  const calls = [],
    unknown = [],
    posts = [];
  let pause;
  const gateReleases = new Set();
  let historyCount = 0,
    historyDegraded = false,
    historyAddress;
  const historyId = (i) => (i + 1).toString(16).padStart(64, "0");
  const stop = require("bottleneck").prototype.stop;
  const stopSpy = observeStops
    ? jest
        .spyOn(require("bottleneck").prototype, "stop")
        .mockImplementation(function (...args) {
          const promise = stop.apply(this, args);
          pendingStops.push(promise);
          return promise;
        })
    : undefined;
  const fetchSpy = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, options = {}) => {
      const parsed = new URL(String(url));
      const path = parsed.pathname.replace(/^\/api\/v0\//, "");
      const call = { path, method: options.method || "GET" };
      calls.push(call);
      const isPost = (options.method || "GET").toUpperCase() === "POST";
      if (isPost) posts.push(path);
      if (
        pause &&
        pause.path === path &&
        (!pause.predicate || pause.predicate(parsed))
      ) {
        const p = pause;
        pause = undefined;
        p.enter();
        await p.release;
      }
      if (isPost) {
        if (!acceptSubmit || path !== "tx/submit")
          throw new Error("cardano fixture: unexpected POST");
        const cbor = Buffer.from(options.body).toString("hex");
        call.cbor = cbor;
        const CSL = require("@emurgo/cardano-serialization-lib-nodejs");
        const tx = CSL.Transaction.from_bytes(Buffer.from(cbor, "hex"));
        const txId = Buffer.from(
          CSL.hash_transaction(tx.body()).to_bytes()
        ).toString("hex");
        if (unknownSubmit)
          throw new Error("Synthetic connection lost after outbound dispatch");
        return new Response(JSON.stringify(txId), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      let data,
        status = 200;
      if (parsed.hostname !== "provider.invalid") {
        const text =
          String(url).includes("phishing") || String(url).includes("scammer")
            ? ""
            : "[]";
        return new Response(text, {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      } else if (path === "blocks/latest")
        data = {
          height: 1000,
          slot: 100000,
          hash: "ab".repeat(32),
          time: 1666756000,
          epoch: 1,
        };
      else if (path === "epochs/latest/parameters") data = protocols;
      else if (path === "genesis") data = genesis;
      else if (path === "network/eras")
        data = [
          {
            start: { time: 0, slot: 0, epoch: 0 },
            end: null,
            parameters: {
              epoch_length: 86400,
              slot_length: 1,
              safe_zone: 86400,
            },
          },
        ];
      else if (path === "network")
        data = {
          stake: { active: "0", live: "0" },
          supply: { circulating: "1000000000000", total: "1000000000000" },
        };
      else if (/^accounts\/[^/]+\/addresses$/.test(path)) data = [];
      else if (/^accounts\/[^/]+$/.test(path)) {
        status = 404;
        data = {
          status_code: 404,
          message: "Public unregistered reward account",
        };
      } else if (
        /^accounts\/[^/]+\/(rewards|withdrawals|registrations|delegations)$/.test(
          path
        )
      )
        data = [];
      else if (/^assets\/[a-f0-9]+$/.test(path))
        data = {
          asset: path.split("/")[1],
          policy_id: "ff".repeat(28),
          asset_name: "aa",
          fingerprint: "asset1cw8hafr8a62qjuzwr89y8x65fnw87fnjmx5eyh",
          quantity: "10",
          initial_mint_tx_hash: "12".repeat(32),
          mint_or_burn_count: 1,
          onchain_metadata: null,
          metadata: tokenMetadata,
        };
      else if (/^addresses\/[^/]+\/transactions$/.test(path)) {
        historyAddress = path.split("/")[1];
        const rows = Array.from({ length: historyCount }, (_, i) => ({
          tx_hash: historyId(i),
          tx_index: 0,
          block_height: 1000 - i,
        })).filter(
          (row) =>
            row.block_height >= Number(parsed.searchParams.get("from") || 0) &&
            row.block_height <=
              Number(parsed.searchParams.get("to") || 2147483647)
        );
        const count = Number(parsed.searchParams.get("count") || 100),
          page = Number(parsed.searchParams.get("page") || 1);
        data = rows.slice((page - 1) * count, page * count);
      } else if (
        /^txs\/[a-f0-9]{64}(?:\/(?:utxos|metadata))?$/.test(path) &&
        Array.from({ length: historyCount }, (_, i) => historyId(i)).includes(
          path.split("/")[1]
        )
      ) {
        const id = path.split("/")[1],
          index = parseInt(id, 16) - 1;
        if (path.endsWith("/metadata")) data = [];
        else if (path.endsWith("/utxos"))
          data = {
            hash: id,
            inputs: historyDegraded
              ? [
                  {
                    address: historyAddress,
                    tx_hash: "ef".repeat(32),
                    output_index: 0,
                    amount: [{ unit: "lovelace", quantity: "1000000" }],
                  },
                ]
              : [],
            outputs: [
              {
                address: historyAddress,
                output_index: 0,
                amount: [
                  { unit: "lovelace", quantity: "900000" },
                  { unit: "ff".repeat(28) + "aa", quantity: "10" },
                ],
                data_hash: null,
                inline_datum: null,
                reference_script_hash: null,
              },
            ],
          };
        else
          data = {
            hash: id,
            block: "ab".repeat(32),
            block_height: 1000 - index,
            slot: 100000 - index,
            index: 0,
            fees: "100000",
            size: 100,
            valid_contract: true,
            pool_retire_count: 0,
            pool_update_count: 0,
            mir_cert_count: 0,
            stake_cert_count: 0,
            delegation_count: 0,
            withdrawal_count: 0,
            redeemer_count: 0,
            asset_mint_or_burn_count: 0,
            invalid_before: null,
            invalid_hereafter: null,
          };
      } else if (/^addresses\/[^/]+\/utxos$/.test(path))
        data = [
          {
            address: path.split("/")[1],
            tx_hash: "12".repeat(32),
            output_index: 0,
            amount: [
              { unit: "lovelace", quantity: "50000000" },
              ...(nativeAsset
                ? [{ unit: "ff".repeat(28) + "aa", quantity: "10" }]
                : []),
            ],
            block: "ab".repeat(32),
            data_hash: null,
            inline_datum: null,
            reference_script_hash: null,
          },
        ];
      else if (/^txs\/[^/]+\/cbor$/.test(path)) {
        status = 404;
        data = {
          status_code: 404,
          message: "Synthetic funding output has no reference script",
        };
      } else {
        unknown.push(path);
        status = 404;
        data = {
          status_code: 404,
          message: "Unknown deterministic fixture endpoint",
        };
      }
      return new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json" },
      });
    });
  return {
    fetchSpy,
    calls,
    posts,
    unknown,
    setHistory(count, degraded = false) {
      historyCount = count;
      historyDegraded = degraded;
    },
    pauseAt(path, predicate) {
      let enter, release;
      const entered = new Promise((r) => {
        enter = r;
      });
      const blocked = new Promise((r) => {
        release = r;
      });
      const releaseGate = () => {
        gateReleases.delete(releaseGate);
        release();
      };
      gateReleases.add(releaseGate);
      pause = { path, predicate, enter, release: blocked };
      return { entered, release: releaseGate };
    },
    async cleanup() {
      for (const release of gateReleases) release();
      for (const { root, router } of roots.splice(0)) {
        root.dispose();
        root.phishingListService.stop();
        router.unlisten();
      }
      await Promise.allSettled(pendingStops.splice(0));
      fetchSpy.mockRestore();
      stopSpy?.mockRestore();
    },
  };
}
async function setup({
  failVault = false,
  failAuthority = false,
  sharedStores,
} = {}) {
  const listeners = new Set(),
    stores = sharedStores ?? new Map();
  globalThis.location = {
    origin: "https://extension.invalid",
    href: "https://extension.invalid/background.html",
  };
  globalThis.browser = {
    runtime: {
      id: "public-cardano-fixture",
      getManifest: () => ({ version: "0.0.0" }),
      getURL: (path) => `https://extension.invalid/${path}`,
      onMessage: {
        addListener: (f) => listeners.add(f),
        removeListener: (f) => listeners.delete(f),
      },
      sendMessage: async (message) => {
        if (!message.port) return;
        for (const listener of listeners) {
          const result = listener(message, {
            url: location.href,
            id: "public-cardano-fixture",
          });
          if (result) return await result;
        }
      },
    },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    windows: {
      getAll: async () => [],
      onCreated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
  };
  const router = new ExtensionRouter(() => ({
    isInternalMsg: true,
    requestInteraction: async () => {
      throw new Error("Unexpected interaction");
    },
  }));
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  const requester = new InExtensionMessageRequester();
  let deviceLock;
  const root = init(
    router,
    (prefix) => {
      if (!stores.has(prefix))
        stores.set(
          prefix,
          new MemoryKVStore(`cardano-fixture-${Math.random()}-${prefix}`)
        );
      const store = stores.get(prefix);
      if (failAuthority && prefix === "chains-v2")
        store.get = async () => {
          throw new Error("authority hydration fault");
        };
      if (failVault && prefix === "vault")
        store.get = async () => {
          throw new Error("hydration fault");
        };
      return store;
    },
    { sendMessage: async () => undefined },
    undefined,
    [
      chain("preview"),
      chain("preprod"),
      {
        ...chain("cosmos"),
        chainId: "cosmoshub-4",
        features: [],
        bip44: { coinType: 118 },
        bech32Config: Bech32Address.defaultBech32Config("cosmos"),
      },
    ],
    [],
    [],
    [],
    {},
    [],
    { organizationName: "public", repoName: "public", branchName: "public" },
    { create: async () => undefined },
    (callback) => {
      deviceLock = callback;
    },
    "https://blocklist.invalid",
    { commonCrypto: {}, getDisabledChainIdentifiers: async () => [] },
    { platform: "extension", mobileOS: "" },
    true,
    "https://tokens.invalid"
  );
  roots.push({ root, router });
  const ready = router.listen("background", root.initFn);
  return {
    root,
    router,
    ready,
    stores,
    send: (msg) => requester.sendMessage("background", msg),
    deviceLock: () => deviceLock?.(),
  };
}
async function unlocked(account = 0) {
  const fixture = await setup();
  await fixture.ready;
  await fixture.root.chainsService.selectChainWithAck("cardano-preview");
  const created = await fixture.send(
    new NewMnemonicKeyMsg(words, { ...hd, account }, "public A", password)
  );
  return { ...fixture, id: created.vaultId };
}

module.exports = { unlocked, setup, installHttp, password };
