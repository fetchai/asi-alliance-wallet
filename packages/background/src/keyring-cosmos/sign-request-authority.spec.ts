/**
 * Every `request-sign-cosmos` producer captures the VaultService session
 * guard and the KeyRingService identity revision before it prepares the
 * request, and re-checks that authority after preparation, before signing or
 * accepting a hardware signature, and before the result is returned. A session
 * transition (lock/unlock) or an owner change (wallet switch, including a
 * switch back to the original wallet) ends the request with a failure: no
 * signature is produced and the dApp promise rejects, even when the final
 * projection looks exactly like the one the request started with.
 */
import { webcrypto } from "crypto";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address, makeADR36AminoSignDoc } from "@keplr-wallet/cosmos";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import {
  AuthInfo,
  SignDoc,
  SignDocDirectAux,
  TxBody,
} from "@keplr-wallet/proto-types/cosmos/tx/v1beta1/tx";
import { Router, JSONUint8Array } from "@keplr-wallet/router";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { VaultService } from "../vault/service";
import { KeyRingService } from "../keyring/service";
import { KeyRingMnemonicService } from "../keyring-mnemonic/service";
import { InteractionService } from "../interaction/service";
import { init as initInteraction } from "../interaction/init";
import { ApproveInteractionV2Msg } from "../interaction/messages";
import { PermissionService } from "../permission/service";
import { PermissionInteractiveService } from "../permission-interactive/service";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import { KeyRingCosmosService } from "./service";
import { init as initCosmos } from "./init";
import {
  RequestCosmosSignAminoADR36Msg,
  RequestCosmosSignAminoMsg,
  RequestCosmosSignDirectAuxMsg,
  RequestCosmosSignDirectMsg,
  RequestSignEIP712CosmosTxMsg_v0,
} from "./messages";

// Deterministic offline WebSocket transport for the sign-attempt tx-tracker
// path (KeyRingCosmosService.trackError -> real TendermintTxTracer). Only the
// transport class is replaced; the tracer and service lifecycle stay real.
// Same shim as requested-approval.integration.spec.ts, restored in afterAll.
class OfflineWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = OfflineWebSocket.CONNECTING;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  constructor(_url: string, _protocols?: string | string[]) {
    setTimeout(() => {
      if (this.readyState === OfflineWebSocket.CLOSED) return;
      this.readyState = OfflineWebSocket.CLOSING;
      this.onerror?.({ type: "error" });
      if (this.readyState !== OfflineWebSocket.CLOSED) {
        this.readyState = OfflineWebSocket.CLOSED;
        this.onclose?.({ type: "close", code: 1006, reason: "offline" });
      }
    }, 0);
  }
  send(_data: unknown) {}
  close() {
    if (this.readyState >= OfflineWebSocket.CLOSING) return;
    this.readyState = OfflineWebSocket.CLOSED;
    setTimeout(
      () => this.onclose?.({ type: "close", code: 1006, reason: "offline" }),
      0
    );
  }
  addEventListener() {}
  removeEventListener() {}
}
const hostWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
beforeAll(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = OfflineWebSocket;
});
afterAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = hostWebSocket;
});

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});

const PASSWORD = "public-authority-password";
const mnemonicA = "abandon ".repeat(23) + "art";
const mnemonicB =
  "legal winner thank year wave sausage worth useful legal winner thank yellow";
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const chain = (
  chainId: string,
  features: string[] = [],
  evm = false
): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  rpc: "https://rpc.invalid.example",
  rest: "https://rest.invalid.example",
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  ...(evm
    ? { evm: { chainId: 9999, rpc: "https://evm.invalid.example" } }
    : {}),
});
const bitcoin: ModularChainInfo = {
  chainId: "bip122:public:native-segwit",
  chainName: "Bitcoin",
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId: "bip122:public",
    rpc: "https://btc.invalid.example",
    rest: "https://btc.invalid.example",
    bip44: { coinType: 0 },
    currencies: [currency],
  },
};
const starknet: ModularChainInfo = {
  chainId: "starknet:public",
  chainName: "Starknet",
  starknet: {
    chainId: "starknet:public",
    rpc: "https://stark.invalid.example",
    currencies: [],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
};

class AuthorityRouter extends Router {
  captures: { uri: string; data: any }[] = [];
  constructor() {
    super((sender) => ({
      sender,
      isInternalMsg: true,
      requestInteraction: async (uri: string, message: any) => {
        this.captures.push({ uri, data: message.data });
        return undefined as any;
      },
    }));
  }
  protected attachHandler() {}
  protected detachHandler() {}
  async send(message: any) {
    return JSONUint8Array.unwrap(
      await this.handleMessage(
        {
          type: message.type(),
          msg: JSONUint8Array.wrap({
            ...message,
            origin: "https://public.example",
          }),
        },
        {
          id: "public",
          url: "https://public.example",
          tab: { id: 1, windowId: 1 } as any,
        }
      )
    );
  }
}

async function fixture() {
  const vault = new VaultService(new MemoryKVStore("sign-auth-vault"));
  await vault.init();
  const analytics = {
    logEvent: jest.fn(),
    logEventIgnoreError: jest.fn(),
  } as unknown as ConstructorParameters<typeof ChainsService>[5];
  const interaction = new InteractionService(
    { sendMessage: async () => undefined } as any,
    { getIsEnabled: () => false } as any
  );
  const chains = new ChainsService(
    new MemoryKVStore("sign-auth-chains"),
    {
      kvStore: new MemoryKVStore("sign-auth-migration"),
      updaterKVStore: new MemoryKVStore("sign-auth-updater"),
    },
    [
      chain("cosmos-1"),
      chain("evm-1", ["eth-address-gen"], true),
      // Ethermint-shaped chain that allows a Ledger key for an EIP-712 Cosmos tx.
      chain("eth_9999-2", ["eth-address-gen", "force-enable-evm-ledger"], true),
      chain("cardano-preview", ["cardano"]),
      bitcoin,
      starknet,
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    analytics,
    interaction,
    undefined
  );
  const ui = new ChainsUIService(
    new MemoryKVStore("sign-auth-ui"),
    chains,
    vault
  );
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const service = new KeyRingService(
    new MemoryKVStore("sign-auth-identity"),
    {
      kvStore: new MemoryKVStore("sign-auth-old"),
      commonCrypto: {} as ConstructorParameters<
        typeof KeyRingService
      >[1]["commonCrypto"],
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => [],
    },
    { sendMessage: async () => undefined } as unknown as ConstructorParameters<
      typeof KeyRingService
    >[2],
    chains,
    ui,
    interaction,
    vault,
    analytics,
    {} as ConstructorParameters<typeof KeyRingService>[8],
    [mnemonicRing]
  );
  await service.init();
  const walletA = await service.createMnemonicKeyRing(
    mnemonicA,
    { account: 1, change: 0, addressIndex: 0 },
    "authority-A",
    PASSWORD
  );
  const walletB = await service.createMnemonicKeyRing(
    mnemonicB,
    { account: 0, change: 0, addressIndex: 0 },
    "authority-B",
    PASSWORD
  );
  await service.selectKeyRing(walletA);
  const permission = new PermissionService(
    new MemoryKVStore("sign-auth-permission"),
    [],
    interaction,
    chains
  );
  const interactive = new PermissionInteractiveService(
    new MemoryKVStore("sign-auth-interactive"),
    permission,
    service,
    chains
  );
  const cosmos = new KeyRingCosmosService(
    chains,
    service,
    interaction,
    ui,
    analytics,
    {} as any,
    [],
    {}
  );
  const router = new AuthorityRouter();
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  initInteraction(router, interaction);
  initCosmos(router, cosmos, interactive);
  await router.listen("background");
  const sign = jest.spyOn(service, "sign");
  return {
    vault,
    chains,
    ui,
    service,
    interaction,
    cosmos,
    router,
    analytics,
    walletA,
    walletB,
    sign,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function settle(ms = 0) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until the producer published its sign interaction, else reports failure. */
async function published(f: Fixture, pending: Promise<unknown>) {
  let failure: unknown;
  void pending.catch((error) => {
    failure = error;
  });
  for (let i = 0; i < 100 && !f.router.captures.length; i++) await settle(2);
  if (!f.router.captures.length)
    throw new Error(
      `no sign interaction; producer failed early: ${String(
        (failure as Error)?.message ?? failure
      )}`
    );
  return f.router.captures.shift()!;
}

/** Settles a promise and returns its rejection reason (undefined on success). */
async function rejection(
  pending: Promise<unknown>
): Promise<Error | undefined> {
  try {
    await pending;
    return undefined;
  } catch (error) {
    return error as Error;
  }
}

const aminoDoc = (chainId = "cosmos-1") => ({
  chain_id: chainId,
  account_number: "0",
  sequence: "0",
  fee: { gas: "0", amount: [] },
  msgs: [],
  memo: "authority",
});
const emptyBody = TxBody.encode(
  TxBody.fromPartial({ messages: [], memo: "authority" })
).finish();
const emptyAuthInfo = AuthInfo.encode(
  AuthInfo.fromPartial({ signerInfos: [] })
).finish();
/** 64-byte stand-in for a device-produced signature. */
const hardwareSignature = new Uint8Array(64).fill(7);

/**
 * One description per `request-sign-cosmos` entry point: the actual router
 * message, the approval payload the sign window would send back, and whether
 * the producer signs locally or accepts a hardware signature.
 */
type Producer = {
  name: string;
  chainId: string;
  ledgerKey: boolean;
  request: (signer: string) => unknown;
  approval: (doc: unknown) => unknown;
};
const amino: Producer = {
  name: "signAmino",
  chainId: "cosmos-1",
  ledgerKey: false,
  request: (signer) =>
    new RequestCosmosSignAminoMsg("cosmos-1", signer, aminoDoc(), {}),
  approval: (doc) => ({ newSignDoc: doc }),
};
const producers: Producer[] = [
  amino,
  {
    name: "signAminoADR36",
    chainId: "cosmos-1",
    ledgerKey: false,
    request: (signer) =>
      new RequestCosmosSignAminoADR36Msg(
        "cosmos-1",
        signer,
        Buffer.from("authority context"),
        {}
      ),
    approval: (doc) => ({ newSignDoc: doc }),
  },
  {
    name: "signDirect",
    chainId: "cosmos-1",
    ledgerKey: false,
    request: (signer) =>
      new RequestCosmosSignDirectMsg(
        "cosmos-1",
        signer,
        {
          bodyBytes: emptyBody,
          authInfoBytes: emptyAuthInfo,
          chainId: "cosmos-1",
          accountNumber: "0",
        },
        {}
      ),
    approval: () => ({
      newSignDocBytes: SignDoc.encode(
        SignDoc.fromPartial({
          bodyBytes: emptyBody,
          authInfoBytes: emptyAuthInfo,
          chainId: "cosmos-1",
          accountNumber: "0",
        })
      ).finish(),
    }),
  },
  {
    name: "signDirectAux",
    chainId: "cosmos-1",
    ledgerKey: false,
    request: (signer) =>
      new RequestCosmosSignDirectAuxMsg(
        "cosmos-1",
        signer,
        {
          bodyBytes: emptyBody,
          publicKey: undefined,
          chainId: "cosmos-1",
          accountNumber: "0",
          sequence: "0",
        },
        {}
      ),
    approval: () => ({
      newSignDocBytes: SignDocDirectAux.encode(
        SignDocDirectAux.fromPartial({
          bodyBytes: emptyBody,
          chainId: "cosmos-1",
          accountNumber: "0",
          sequence: "0",
        })
      ).finish(),
    }),
  },
  {
    name: "requestSignEIP712CosmosTx_v0",
    chainId: "eth_9999-2",
    ledgerKey: true,
    request: (signer) =>
      new RequestSignEIP712CosmosTxMsg_v0(
        "eth_9999-2",
        signer,
        {
          types: {
            EIP712Domain: [
              { name: "name", type: "string" },
              { name: "chainId", type: "uint256" },
            ],
          },
          domain: { name: "authority", chainId: 9999 },
          primaryType: "EIP712Domain",
        },
        aminoDoc("eth_9999-2"),
        {}
      ),
    approval: (doc) => ({ newSignDoc: doc, signature: hardwareSignature }),
  },
];
/** Amino producer driven with a hardware key: the device signature is accepted. */
const aminoHardware: Producer = {
  ...amino,
  name: "signAmino with a hardware key",
  ledgerKey: true,
  approval: (doc) => ({ newSignDoc: doc, signature: hardwareSignature }),
};

/** Presents the key ring as a Ledger key for the whole request lifecycle. */
function asHardwareKey(f: Fixture) {
  const actual = f.service.getKeyInfo.bind(f.service);
  jest.spyOn(f.service, "getKeyInfo").mockImplementation((vaultId: string) => {
    const info = actual(vaultId);
    return info ? { ...info, type: "ledger" } : info;
  });
}

/** Starts a producer through the real router; returns the pending dApp call. */
async function start(f: Fixture, producer: Producer) {
  if (producer.ledgerKey) asHardwareKey(f);
  const key = await f.cosmos.getKeySelected(producer.chainId);
  const pending = f.router.send(producer.request(key.bech32Address));
  const captured = await published(f, pending);
  const signDoc =
    producer.name === "signAminoADR36"
      ? makeADR36AminoSignDoc(key.bech32Address, "authority context")
      : aminoDoc(producer.chainId);
  return {
    key,
    pending,
    id: captured.data.id as string,
    data: captured.data.data as any,
    approve: async () => {
      await f.router.send(
        new ApproveInteractionV2Msg(
          captured.data.id,
          producer.approval(signDoc)
        )
      );
    },
  };
}

const txSignedEvents = (f: Fixture) =>
  (f.analytics.logEventIgnoreError as jest.Mock).mock.calls.filter(
    (call) => call[0] === "tx_signed"
  );

describe("Cosmos sign producers fence the captured session and identity", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("captures authority before preparation: a switch back during key derivation aborts before the sign window exists", async () => {
    const f = await fixture();
    const key = await f.cosmos.getKey(f.walletA, "cosmos-1");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.service.getPubKey.bind(f.service);
    const getPubKey = jest
      .spyOn(f.service, "getPubKey")
      .mockImplementation(async (chainId: string, vaultId: string) => {
        await gate;
        return original(chainId, vaultId);
      });
    const pending = f.router.send(
      new RequestCosmosSignAminoMsg(
        "cosmos-1",
        key.bech32Address,
        aminoDoc(),
        {}
      )
    );
    for (let i = 0; i < 100 && !getPubKey.mock.calls.length; i++)
      await settle(2);
    expect(getPubKey).toHaveBeenCalled();
    // The popup has no projection yet: the request is still being prepared.
    expect(f.router.captures).toHaveLength(0);
    // Owner churn that ends on the very same wallet, while preparation runs.
    await f.service.selectKeyRing(f.walletB);
    await f.service.selectKeyRing(f.walletA);
    release();
    const error = await rejection(pending);
    expect(error?.message).toMatch(/wallet_changed/);
    expect(f.router.captures).toHaveLength(0);
    expect(f.interaction.getInteractionWaitingDataArray()).toHaveLength(0);
    expect(f.sign).not.toHaveBeenCalled();
  });

  it("lock then unlock before the first approval revokes the request although the projection looks valid again", async () => {
    const f = await fixture();
    const run = await start(f, amino);
    expect(run.data.keyId).toBe(f.walletA);
    await f.vault.lock();
    await f.vault.unlock(PASSWORD);
    // The popup would now see a lawful owner again.
    expect(f.service.keyRingStatus).toBe("unlocked");
    expect(f.service.selectedVaultId).toBe(f.walletA);
    await run.approve();
    const error = await rejection(run.pending);
    expect(error?.message).toMatch(/Vault operation revoked/);
    expect(f.sign).not.toHaveBeenCalled();
    expect(txSignedEvents(f)).toHaveLength(0);
  });

  it("a wallet switch back before approval revokes the request even though the payload owner matches again", async () => {
    const f = await fixture();
    const run = await start(f, amino);
    await f.service.selectKeyRing(f.walletB);
    await f.service.selectKeyRing(f.walletA);
    // The payload owner binding alone cannot see this: the selected wallet is
    // the original one and matches the request payload.
    expect(f.service.selectedVaultId).toBe(f.walletA);
    expect(f.service.getKeyInfo(f.walletA)?.id).toBe(run.data.keyId);
    expect(f.service.getKeyInfo(f.walletA)?.type).toBe(run.data.keyType);
    await run.approve();
    const error = await rejection(run.pending);
    expect(error?.message).toMatch(/wallet_changed/);
    expect(f.sign).not.toHaveBeenCalled();
  });

  it("a switch back between signing and the result never returns the signature", async () => {
    const f = await fixture();
    // Reuse the fixture's spy: re-spying a mocked method would make the
    // wrapper call itself. The real implementation comes from the prototype.
    const original = KeyRingService.prototype["sign"].bind(f.service);
    const sign = f.sign;
    sign.mockImplementation(async (chainId, vaultId, data, digestMethod) => {
      const signing = original(chainId, vaultId, data, digestMethod);
      await f.service.selectKeyRing(f.walletB);
      await f.service.selectKeyRing(f.walletA);
      return signing;
    });
    const run = await start(f, amino);
    await run.approve();
    const error = await rejection(run.pending);
    expect(error?.message).toMatch(/wallet_changed/);
    // The local signature was computed, and still never reached the dApp.
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("a hardware signature is refused after the session changed", async () => {
    const f = await fixture();
    const run = await start(f, aminoHardware);
    await f.vault.lock();
    await f.vault.unlock(PASSWORD);
    await run.approve();
    const error = await rejection(run.pending);
    expect(error?.message).toMatch(/Vault operation revoked/);
    expect(f.sign).not.toHaveBeenCalled();
    expect(txSignedEvents(f)).toHaveLength(0);
  });

  it.each([...producers, aminoHardware].map((p) => [p.name, p] as const))(
    "%s: a switch back before approval ends the request with a failure and no signature",
    async (_name, producer) => {
      const f = await fixture();
      const run = await start(f, producer);
      expect(run.data.keyId).toBe(f.walletA);
      await f.service.selectKeyRing(f.walletB);
      await f.service.selectKeyRing(f.walletA);
      await run.approve();
      const error = await rejection(run.pending);
      expect(error?.message).toMatch(/wallet_changed/);
      expect(f.sign).not.toHaveBeenCalled();
      expect(txSignedEvents(f)).toHaveLength(0);
    }
  );

  it.each(producers.map((p) => [p.name, p] as const))(
    "%s: an unchanged session and owner still sign the requested context",
    async (_name, producer) => {
      const f = await fixture();
      const run = await start(f, producer);
      await run.approve();
      expect(await rejection(run.pending)).toBeUndefined();
      if (producer.ledgerKey) expect(f.sign).not.toHaveBeenCalled();
      else expect(f.sign).toHaveBeenCalledTimes(1);
    }
  );
});
