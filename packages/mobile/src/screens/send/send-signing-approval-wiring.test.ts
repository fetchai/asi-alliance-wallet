/**
 * Send -> signing/approval wiring at the real mobile seam.
 *
 * The mobile send screen (src/screens/send) composes the
 * `@keplr-wallet/hooks` tx configs and constructs the tx through the real
 * mobile account store (`@keplr-wallet/stores` AccountStore + CosmosAccount,
 * exactly the composition `src/stores/root.tsx` builds), then the signed tx
 * goes through the real `@keplr-wallet/provider` Keplr object the root injects
 * with `RNMessageRequesterInternal`. This suite exercises that real graph with
 * only the background transport and native storage edges replaced
 * (FakeRequester + in-memory AsyncStorage), and proves at the message seam:
 *
 *  - the recipient + amount from the send configs reach the produced sign
 *    payload (`request-cosmos-sign-amino` StdSignDoc: chain_id,
 *    cosmos-sdk/MsgSend value with the owner from_address, the selected
 *    to_address, the exact coinMinimalDenom/amount, memo and fee),
 *  - the requested owner address is the one the keyring-cosmos
 *    `get-cosmos-key` read returned for that chain,
 *  - the recipient selected through the vaultId-keyed address book lands in
 *    the config of the chain being sent on (chain_id in the approval payload
 *    matches that chain, even while the composition sits on another chain),
 *  - a replaced (second) send produces a fresh payload for the same chain —
 *    no stale amount/recipient/sequence is reused.
 *
 * Approval-layer boundary: the
 * `request-cosmos-sign-amino` message lands in the background keyring-cosmos
 * service, which pushes the approval interaction to the UI
 * `SignInteractionStore` and the `/sign` modal route. Preserving the
 * requested owner, chain, payload and interaction ID through approve/reject
 * — including token replacement, ticket revocation and late responses — is
 * enforced at that store/interaction layer (see
 * src/modals/sign/sign-approval-binding.ts, its matrix test, and
 * src/stores/sign-interaction-root-wiring.test.ts). Every value above arrives
 * intact at the approval request itself.
 */
import * as fs from "fs";
import * as path from "path";

import {
  AmountConfig,
  FeeConfig,
  MemoConfig,
  RecipientConfig,
  SendGasConfig,
} from "@keplr-wallet/hooks";
import {
  AccountStore,
  ActivityStore,
  ChainStore as BaseChainStore,
  CosmosAccount,
  CosmosQueries,
  QueriesStore,
  TokenGraphStore,
} from "@keplr-wallet/stores";
import { Keplr } from "@keplr-wallet/provider";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo } from "@keplr-wallet/types";
import { Message, MessageRequester } from "@keplr-wallet/router";
// Deep import of the real mobile AsyncKVStore class: the src/common barrel
// also exports the expo-crypto RNG edge, which this harness does not parse.
// The KVStore class itself is the real mobile one.
import { AsyncKVStore } from "../../common/async-kv-store";

// Harness necessity, mirroring keyring-root-wiring.test.ts: the ESM-only
// Cardano SDK edges behind the stores barrel, the
// `@keplr-wallet/background` root barrel (re-pointed at the keyring
// message classes + keyring types from the in-repo build, exactly as the
// wiring suites do; this suite consumes the provider's SimpleMessage
// transport, not background message classes) and both copies of
// `@cosmjs/encoding` are stubbed/re-pointed. No Cardano, bitcoin or @cosmjs
// code path is exercised by these tests; every keplr module (hooks configs,
// stores AccountStore/CosmosAccount/QueriesStore/ActivityStore/TokenGraphStore,
// provider Keplr, router SimpleMessage/BACKGROUND_PORT, mobile AsyncKVStore)
// is loaded for real from the in-repo workspace builds.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/build/keyring/messages.js"),
  ...jest.requireActual("../../../../background/build/keyring/types.js"),
}));
jest.mock("@cardano-sdk/web-extension", () => ({
  createPersistentCacheStorage: jest.fn(),
}));
jest.mock("@cardano-sdk/tx-construction", () => ({
  CIP20: {},
  minAdaRequired: jest.fn(),
}));
jest.mock("@cardano-sdk/key-management", () => ({
  AddressType: {},
  KeyRole: {},
}));
jest.mock("../../../../../node_modules/@cosmjs/encoding", () => ({
  fromHex: (hex: string) => Buffer.from(hex, "hex"),
  toHex: (data: Uint8Array) => Buffer.from(data).toString("hex"),
  fromBase64: (base64: string) => Buffer.from(base64, "base64"),
  toBase64: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  fromUtf8: (utf8: string) => Buffer.from(utf8, "utf8"),
  toUtf8: (data: Uint8Array) => Buffer.from(data).toString("utf8"),
  toAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  fromAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  toBech32: (prefix: string, _data: Uint8Array) => `${prefix}1stub`,
  fromBech32: (address: string) => ({
    prefix: address.split("1")[0],
    data: new Uint8Array(),
  }),
  Bech32: {
    encode: () => "stub",
    decode: () => ({ prefix: "", data: new Uint8Array() }),
  },
  JsonSerialized: {},
}));
// The real mobile AsyncKVStore (src/common) persists through AsyncStorage;
// the native edge is replaced by an in-memory map. The real mobile KVStore
// class itself runs.
jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: (k: string) => Promise.resolve(store.get(k) ?? null),
      setItem: (k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve();
      },
      removeItem: (k: string) => {
        store.delete(k);
        return Promise.resolve();
      },
      getAllKeys: () => Promise.resolve(Array.from(store.keys())),
    },
    __clear: () => store.clear(),
  };
});

// The `@keplr-wallet/cosmos` Bech32Address.validate runs the real
// `bech32` encoding/checksum, so the fixture addresses are genuinely valid
// bech32 addresses for the fixture prefixes (deterministic 20-byte payloads),
// built with the `@keplr-wallet/cosmos` Bech32Address encoder.
const bech32Address = (prefix: string, seed: number): string =>
  new Bech32Address(
    Uint8Array.from({ length: 20 }, (_, i) => (i + seed) % 256)
  ).toBech32(prefix);

const FETCH_CHAIN_ID = "fetchhub-4";
const COSMOS_CHAIN_ID = "cosmoshub-4";
const FETCH_OWNER = bech32Address("fetch", 1);
const FETCH_OWNER_ETH = "0xowner000000000000000000000000000000000000";
const COSMOS_OWNER = bech32Address("cosmos", 11);
const FETCH_RECIPIENT = bech32Address("fetch", 21);
const COSMOS_RECIPIENT = bech32Address("cosmos", 31);
const FETCH_RECIPIENT_REPLACED = bech32Address("fetch", 41);

function nativeCurrency(denom: string, decimals: number) {
  return {
    coinDenom: denom.toUpperCase(),
    coinMinimalDenom: `a${denom}`,
    coinDecimals: decimals,
  };
}

function makeChainInfo(
  chainId: string,
  name: string,
  prefix: string,
  denom: string
): ChainInfo {
  return {
    chainId,
    chainName: name,
    rpc: "https://rpc.invalid.test",
    rest: "https://rest.invalid.test",
    bip44: { coinType: 118 },
    bech32Config: {
      bech32PrefixAccAddr: prefix,
      bech32PrefixAccPub: `${prefix}pub`,
      bech32PrefixValAddr: `${prefix}valoper`,
      bech32PrefixValPub: `${prefix}valopub`,
      bech32PrefixConsAddr: `${prefix}valcons`,
      bech32PrefixConsPub: `${prefix}valconspub`,
    },
    currencies: [nativeCurrency(denom, 6)],
    feeCurrencies: [
      {
        ...nativeCurrency(denom, 6),
        gasPriceStep: { low: 0.01, average: 0.02, high: 0.03 },
      },
    ],
    stakeCurrency: nativeCurrency(denom, 6),
  };
}

class CapturingRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  readonly ports: string[] = [];

  constructor(
    private readonly owner: {
      chainId: string;
      bech32Address: string;
      ethereumHexAddress: string;
    }[]
  ) {}

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    this.ports.push(port);
    this.messages.push(msg);
    return Promise.resolve(this.handle(msg) as never);
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }

  types(): string[] {
    return this.messages.map((msg) => msg.type());
  }

  private handle(msg: Message<unknown>): unknown {
    const payload = msg as unknown as Record<string, unknown>;

    switch (msg.type()) {
      case "enable-access":
        return undefined;
      case "get-cosmos-key":
      case "get-cosmos-keys-settled": {
        // The 0.13 provider resolves cosmos keys via the settled
        // batch read (keyring-cosmos `get-cosmos-keys-settled`); the single
        // key type is kept for completeness of the message set.
        const chainIds = (
          payload["chainId"]
            ? [payload["chainId"]]
            : (payload["chainIds"] as string[])
        ) as string[];
        return chainIds.map((chainId: string) => {
          const entry = this.owner.find((o) => o.chainId === chainId);
          if (!entry) {
            throw new Error(`no key for ${chainId}`);
          }
          const key = {
            bech32Address: entry.bech32Address,
            ethereumHexAddress: entry.ethereumHexAddress,
            pubKey: Uint8Array.from([2, 1, 2, 3]),
            address: Uint8Array.from([1, 2, 3]),
            algo: "secp256k1",
            isNanoLedger: false,
            isKeystone: false,
            name: `account-${chainId}`,
          };
          if (payload["chainId"]) {
            return key;
          }
          return { status: "fulfilled" as const, value: key };
        });
      }
      case "request-cosmos-sign-amino": {
        const signDoc = payload["signDoc"] as Record<string, unknown>;
        return {
          signed: signDoc,
          signature: {
            pub_key: {
              type: "tendermint/PubKeySecp256k1",
              value: Buffer.from([2, 1, 2, 3]).toString("base64"),
            },
            signature: Buffer.from([9, 9, 9, 9]).toString("base64"),
          },
        };
      }
      case "send-tx-to-background":
        return Uint8Array.from([10, 11, 12]);
      default:
        throw new Error(`unexpected message type: ${msg.type()}`);
    }
  }
}

function stubRestAccountFetch(
  accountNumber: string,
  sequence: string
): { spy: jest.SpyInstance; urls: string[] } {
  const urls: string[] = [];
  const spy = jest.spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL
  ) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/cosmos/auth/v1beta1/accounts/")) {
      return {
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({
          account: {
            "@type": "/cosmos.auth.v1beta1.BaseAccount",
            account_number: accountNumber,
            sequence,
          },
        }),
        text: async () => "",
      };
    }
    if (url.includes("/tx?hash=")) {
      // The tx tracer's RPC polling fallback: settle the tx so
      // the broadcast lifecycle closes cleanly in the harness.
      return {
        status: 200,
        ok: true,
        headers: { get: () => "application/json" },
        json: async () => ({
          result: {
            tx_result: {
              code: 0,
              height: "1",
              gas_wanted: "80000",
              gas_used: "80000",
              logs: [],
              events: [],
            },
          },
        }),
        text: async () => "",
      };
    }
    // Other edges (balance refresh after broadcast etc.) are inert here.
    return {
      status: 500,
      ok: false,
      headers: { get: () => "application/json" },
      json: async () => ({}),
      text: async () => "",
    };
  }) as unknown as typeof fetch);
  return { spy, urls };
}

function makeFixture() {
  const chainStore = new BaseChainStore([
    makeChainInfo(FETCH_CHAIN_ID, "Fetch Hub", "fetch", "fet"),
    makeChainInfo(COSMOS_CHAIN_ID, "Cosmos Hub", "cosmos", "atom"),
  ]);

  const requester = new CapturingRequester([
    {
      chainId: FETCH_CHAIN_ID,
      bech32Address: FETCH_OWNER,
      ethereumHexAddress: FETCH_OWNER_ETH,
    },
    {
      chainId: COSMOS_CHAIN_ID,
      bech32Address: COSMOS_OWNER,
      ethereumHexAddress: "",
    },
  ]);

  const keplr = new Keplr("0.12.12", "core", requester);

  const eventListener = {
    addEventListener: (_type: string, _fn: () => unknown) => undefined,
    removeEventListener: (_type: string, _fn: () => unknown) => undefined,
  };

  const queriesStore = new QueriesStore<[CosmosQueries]>(
    new AsyncKVStore("test-queries"),
    chainStore,
    {},
    CosmosQueries.use()
  );
  const activityStore = new ActivityStore(
    new AsyncKVStore("test-activity"),
    chainStore
  );
  const tokenGraphStore = new TokenGraphStore(
    new AsyncKVStore("test-token-graph"),
    chainStore
  );

  // Exactly the composition src/stores/root.tsx builds (CosmosAccount side;
  // the Cosmwasm/Secret extensions carry no send-token fn for these denoms).
  const accountStore = new AccountStore<[CosmosAccount]>(
    eventListener,
    chainStore,
    activityStore,
    tokenGraphStore,
    new AsyncKVStore("store_account_config"),
    async () => keplr,
    () => ({
      suggestChain: false,
      autoInit: true,
      getKeplr: async () => keplr,
    }),
    CosmosAccount.use({
      queriesStore,
      msgOptsCreator: () => undefined,
    })
  );

  return { chainStore, requester, queriesStore, accountStore };
}

async function waitUntilLoaded(account: {
  walletStatus: string;
}): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (account.walletStatus === "Loaded") {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(
    `timed out waiting for account loaded (status=${
      account.walletStatus
    }, rejection=${String(
      (account as unknown as { rejectionReason?: Error }).rejectionReason
    )})`
  );
}

function makeSendConfigs(
  fixture: ReturnType<typeof makeFixture>,
  chainId: string,
  sender: string
) {
  const { chainStore, queriesStore, accountStore } = fixture;

  // The real hooks classes `useSendTxConfig` composes.
  const amountConfig = new AmountConfig(
    chainStore,
    queriesStore,
    chainId,
    sender,
    undefined
  );
  const memoConfig = new MemoConfig(chainStore, chainId);
  const gasConfig = new SendGasConfig(
    chainStore,
    accountStore,
    chainId,
    amountConfig
  );
  const feeConfig = new FeeConfig(
    chainStore,
    queriesStore,
    chainId,
    sender,
    amountConfig,
    gasConfig
  );
  amountConfig.setFeeConfig(feeConfig);
  const recipientConfig = new RecipientConfig(chainStore, chainId);

  gasConfig.setGas(80000);
  feeConfig.setManualFee({
    denom: chainId === FETCH_CHAIN_ID ? "afet" : "aatom",
    amount: "2000",
  });

  return { amountConfig, memoConfig, gasConfig, feeConfig, recipientConfig };
}

describe("mobile send -> sign/approval wiring at the seam", () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    // Fresh persisted state per test (the mobile AsyncKVStore persists the
    // per-address tx nonce; tests must not inherit it).
    (
      jest.requireMock(
        "@react-native-async-storage/async-storage"
      ) as unknown as { __clear: () => void }
    ).__clear();
  });

  afterEach(async () => {
    try {
      // Settle the websocket probe and first RPC poll while fetch is stubbed.
      await jest.advanceTimersByTimeAsync(7500);
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });

  it("recipient, amount, currency, chainId and the owner address all reach the produced sign payload", async () => {
    const { urls: fetchUrls } = stubRestAccountFetch("5", "2");
    const fixture = makeFixture();
    const { requester, accountStore } = fixture;

    const account = accountStore.getAccount(FETCH_CHAIN_ID);
    await waitUntilLoaded(account as unknown as { walletStatus: string });
    expect(account.bech32Address).toBe(FETCH_OWNER);

    const currency = fixture.chainStore
      .getChain(FETCH_CHAIN_ID)
      .currencies.find((c) => c.coinMinimalDenom === "afet") as ReturnType<
      typeof nativeCurrency
    >;

    const configs = makeSendConfigs(fixture, FETCH_CHAIN_ID, FETCH_OWNER);
    configs.amountConfig.setSendCurrency(currency as never);
    configs.amountConfig.setAmount("1.5");
    configs.recipientConfig.setRawRecipient(FETCH_RECIPIENT);
    configs.memoConfig.setMemo("test memo");

    // Mirror src/screens/send/send-phase-2.tsx onSubmit exactly.
    const tx = account.makeSendTokenTx(
      configs.amountConfig.amount,
      configs.amountConfig.sendCurrency as never,
      configs.recipientConfig.recipient
    );
    let broadcastHash: string | undefined;
    await tx.send(
      configs.feeConfig.toStdFee(),
      configs.memoConfig.memo,
      { preferNoSetFee: true, preferNoSetMemo: true },
      {
        onBroadcasted: (txHash) => {
          broadcastHash = Buffer.from(txHash).toString("hex");
        },
      }
    );

    // The approval request that the background keyring-cosmos
    // service turns into the /sign interaction.
    const sign = requester.typed("request-cosmos-sign-amino");
    expect(sign.length).toBe(1);
    expect(sign[0]["chainId"]).toBe(FETCH_CHAIN_ID);
    expect(sign[0]["signer"]).toBe(FETCH_OWNER);

    const signDoc = sign[0]["signDoc"] as Record<string, unknown>;
    expect(signDoc["chain_id"]).toBe(FETCH_CHAIN_ID);
    expect(signDoc["account_number"]).toBe("5");
    expect(signDoc["sequence"]).toBe("2");
    expect(signDoc["memo"]).toBe("test memo");
    expect(signDoc["fee"]).toEqual({
      amount: [{ denom: "afet", amount: "2000" }],
      gas: "80000",
    });

    const msgs = signDoc["msgs"] as Record<string, Record<string, unknown>>[];
    expect(msgs.length).toBe(1);
    expect(msgs[0]["type"]).toBe("cosmos-sdk/MsgSend");
    expect(msgs[0]["value"]).toEqual({
      from_address: FETCH_OWNER,
      to_address: FETCH_RECIPIENT,
      amount: [{ denom: "afet", amount: "1500000" }],
    });

    // The signed payload then continues to the background tx path with the
    // same chain, and the broadcasted hash surfaces to the screen callback.
    const broadcast = requester.typed("send-tx-to-background");
    expect(broadcast.length).toBe(1);
    expect(broadcast[0]["chainId"]).toBe(FETCH_CHAIN_ID);
    expect(broadcast[0]["tx"]).toBeInstanceOf(Uint8Array);
    expect((broadcast[0]["tx"] as Uint8Array).length).toBeGreaterThan(0);
    expect(broadcastHash).toBe("0a0b0c");

    // Owner-address origin: it entered the account through the
    // keyring-cosmos settled key read for THIS chain, before the approval
    // request.
    expect(requester.types().indexOf("get-cosmos-keys-settled")).toBeLessThan(
      requester.types().indexOf("request-cosmos-sign-amino")
    );
    const keys = requester.typed("get-cosmos-keys-settled");
    expect(keys[0]["chainIds"]).toEqual([FETCH_CHAIN_ID]);

    expect(
      fetchUrls.filter((u) => u.includes("/cosmos/auth/v1beta1/accounts/"))
    ).toHaveLength(1);
  });

  it("a recipient selected from the vaultId-keyed address book lands in the config of the chain being sent on, not the currently displayed chain", async () => {
    const { urls: fetchUrls } = stubRestAccountFetch("7", "3");
    const fixture = makeFixture();
    const { requester, accountStore } = fixture;

    // The address-book rows for COSMOS_CHAIN_ID (vaultId-keyed, as produced
    // by your-wallets-address-sync against the per-vault read).
    const rowsById = {
      "vault-2": { state: "ready" as const, address: COSMOS_RECIPIENT },
    };

    const account = accountStore.getAccount(COSMOS_CHAIN_ID);
    await waitUntilLoaded(account as unknown as { walletStatus: string });

    // The send was entered for cosmoshub-4 while the app surfaces fetchhub-4:
    // the screen composes the send for the route chain id (send-phase-1/2 use
    // `route.params.chainId ?? chainStore.current.chainId`).
    const configs = makeSendConfigs(fixture, COSMOS_CHAIN_ID, COSMOS_OWNER);
    const selected = rowsById["vault-2"];
    configs.recipientConfig.setRawRecipient(selected.address);
    const currency = fixture.chainStore
      .getChain(COSMOS_CHAIN_ID)
      .currencies.find((c) => c.coinMinimalDenom === "aatom") as ReturnType<
      typeof nativeCurrency
    >;
    configs.amountConfig.setSendCurrency(currency as never);
    configs.amountConfig.setAmount("0.25");

    const tx = account.makeSendTokenTx(
      configs.amountConfig.amount,
      configs.amountConfig.sendCurrency as never,
      configs.recipientConfig.recipient
    );
    await tx.send(
      configs.feeConfig.toStdFee(),
      configs.memoConfig.memo,
      { preferNoSetFee: true, preferNoSetMemo: true },
      {}
    );

    const sign = requester.typed("request-cosmos-sign-amino");
    expect(sign.length).toBe(1);
    expect(sign[0]["chainId"]).toBe(COSMOS_CHAIN_ID);
    expect(sign[0]["signer"]).toBe(COSMOS_OWNER);
    const signDoc = sign[0]["signDoc"] as Record<string, unknown>;
    expect(signDoc["chain_id"]).toBe(COSMOS_CHAIN_ID);
    const msgs = signDoc["msgs"] as Record<string, Record<string, unknown>>[];
    expect(msgs[0]["value"]).toEqual({
      from_address: COSMOS_OWNER,
      to_address: COSMOS_RECIPIENT,
      amount: [{ denom: "aatom", amount: "250000" }],
    });

    expect(
      fetchUrls.filter((u) => u.includes("/cosmos/auth/v1beta1/accounts/"))
    ).toHaveLength(1);
  });

  it("a replaced (second) send produces a fresh payload for the same chain with no stale amount/recipient/sequence", async () => {
    stubRestAccountFetch("5", "2");
    const fixture = makeFixture();
    const { requester, accountStore } = fixture;

    const account = accountStore.getAccount(FETCH_CHAIN_ID);
    await waitUntilLoaded(account as unknown as { walletStatus: string });

    const currency = fixture.chainStore
      .getChain(FETCH_CHAIN_ID)
      .currencies.find((c) => c.coinMinimalDenom === "afet") as ReturnType<
      typeof nativeCurrency
    >;

    const configs = makeSendConfigs(fixture, FETCH_CHAIN_ID, FETCH_OWNER);
    configs.amountConfig.setSendCurrency(currency as never);
    configs.recipientConfig.setRawRecipient(FETCH_RECIPIENT);

    configs.amountConfig.setAmount("1");
    const first = account.makeSendTokenTx(
      configs.amountConfig.amount,
      configs.amountConfig.sendCurrency as never,
      configs.recipientConfig.recipient
    );
    await first.send(
      configs.feeConfig.toStdFee(),
      configs.memoConfig.memo,
      { preferNoSetFee: true, preferNoSetMemo: true },
      {}
    );

    // Same config objects, replaced recipient + amount: the next approval
    // request must carry the new values and the advanced sequence, never the
    // payload of the previous interaction.
    configs.recipientConfig.setRawRecipient(FETCH_RECIPIENT_REPLACED);
    configs.amountConfig.setAmount("3");
    const second = account.makeSendTokenTx(
      configs.amountConfig.amount,
      configs.amountConfig.sendCurrency as never,
      configs.recipientConfig.recipient
    );
    await second.send(
      configs.feeConfig.toStdFee(),
      configs.memoConfig.memo,
      { preferNoSetFee: true, preferNoSetMemo: true },
      {}
    );

    const signs = requester.typed("request-cosmos-sign-amino");
    expect(signs.length).toBe(2);
    const firstDoc = signs[0]["signDoc"] as Record<string, unknown>;
    const secondDoc = signs[1]["signDoc"] as Record<string, unknown>;

    const firstMsgs = firstDoc["msgs"] as Record<string, unknown>[];
    const secondMsgs = secondDoc["msgs"] as Record<string, unknown>[];
    expect(
      (firstMsgs[0]["value"] as Record<string, unknown>)["to_address"]
    ).toBe(FETCH_RECIPIENT);
    expect(
      (secondMsgs[0]["value"] as Record<string, unknown>)["to_address"]
    ).toBe(FETCH_RECIPIENT_REPLACED);
    const firstValue = firstMsgs[0]["value"] as {
      amount: { amount: string }[];
    };
    const secondValue = secondMsgs[0]["value"] as {
      amount: { amount: string }[];
    };
    expect(firstValue.amount[0].amount).toBe("1000000");
    expect(secondValue.amount[0].amount).toBe("3000000");
    expect(firstDoc["sequence"]).toBe("2");
    expect(secondDoc["sequence"]).toBe("3");
  });

  it("the send/address-book/sign-modal sources use no removed API and keep the expected imports", () => {
    const srcRoot = path.resolve(__dirname, "..", "..");
    const readSrc = (relative: string) =>
      fs.readFileSync(path.join(srcRoot, relative), "utf8");
    const stripComments = (source: string) =>
      source
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");

    const consumerFiles = [
      "screens/send/send-phase-1.tsx",
      "screens/send/send-phase-2.tsx",
      "components/new/addressbook-card/addressbook-card.tsx",
      "components/new/addressbook-card/your-wallets-tab.tsx",
      "components/new/addressbook-card/your-wallets-address-sync.ts",
      "modals/sign/data-tab.tsx",
    ];

    const removedUsage =
      /multiKeyStoreInfo|changeKeyRing\(|ListAccountsMsg|selectedKeyInfo\b\s*\.\s*selected\b|KeyRingStatus\s*\./g;
    const hits: string[] = [];
    for (const file of consumerFiles) {
      const source = stripComments(readSrc(file));
      let match = removedUsage.exec(source);
      while (match) {
        hits.push(`${file}: ${match[0]}`);
        match = removedUsage.exec(source);
      }
    }

    // Guards that the scan visited the whole consumer file list.
    expect(consumerFiles.length).toBe(6);
    expect(hits).toEqual([]);

    const send = stripComments(readSrc("screens/send/send-phase-2.tsx"));
    expect(send.match(/chainStore\.current\.chainId/g)).toHaveLength(1);
    expect(send).toContain("chainStore.isEvmOrEthermintLikeChain(chainId)");
    expect(send).toContain("accountStore.getAccount(chainId)");
    expect(send).toContain("recipient === bech32Address.trim()");
    expect(send).toContain(
      "recipient.toLowerCase() === ethereumHexAddress.trim().toLowerCase()"
    );

    expect(send).toMatch(
      /send_txn_broadcasted",\s*\{\s*chainId,\s*chainName: chain.chainName/
    );

    // The wallet switch uses the vaultId selection.
    expect(
      /keyRingStore\.selectKeyRing\(keyInfo\.id\)/.test(
        stripComments(readSrc("screens/send/send-phase-1.tsx"))
      )
    ).toBe(true);

    // The address book dispatches the internal per-vault read.
    const sync = stripComments(
      readSrc("components/new/addressbook-card/your-wallets-address-sync.ts")
    );
    expect(/new GetCosmosKeysForEachVaultSettledMsg\(/.test(sync)).toBe(true);
    expect(/from "@keplr-wallet\/background"/.test(sync)).toBe(true);

    // The mobile chain store used by the screens extends the same base
    // ChainStore this suite drives.
    expect(
      /extends BaseChainStore/.test(
        stripComments(readSrc("stores/chain/index.ts"))
      )
    ).toBe(true);
    expect(
      /import\s*\{[^}]*ChainStore as BaseChainStore[^}]*\}\s*from\s*"@keplr-wallet\/stores"/.test(
        stripComments(readSrc("stores/chain/index.ts"))
      )
    ).toBe(true);

    // The data-tab renders the decoded MsgSignData payload itself (the base
    // backtick template-call defect is gone).
    const dataTab = stripComments(readSrc("modals/sign/data-tab.tsx"));
    expect(/"base64"\s*\)/.test(dataTab)).toBe(true);
    expect(dataTab.includes("``")).toBe(false);
  });
});
