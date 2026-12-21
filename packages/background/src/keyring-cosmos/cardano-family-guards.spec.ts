import { webcrypto } from "crypto";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { VaultService } from "../vault/service";
import { KeyRingService } from "../keyring/service";
import { KeyRingMnemonicService } from "../keyring-mnemonic/service";

// Deterministic offline WebSocket transport for the sign-attempt tx-tracker
// path (KeyRingCosmosService.trackError -> real TendermintTxTracer). Only the
// transport class is replaced; the tracer and service lifecycle stay real.
// Node 22's undici WebSocket re-fires `error` synchronously from close(),
// which makes the tracer's error handler recurse forever. Browser WebSocket
// semantics (error/close each at most once, asynchronously; close() on a
// failed socket is a no-op) are provided here. Restored in afterAll so the
// swap cannot leak into other suites of a runInBand run.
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
const mnemonic = "abandon ".repeat(23) + "art";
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
    ? { evm: { chainId: 9001, rpc: "https://evm.invalid.example" } }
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
async function setup() {
  const vault = new VaultService(new MemoryKVStore("cosmos-vault"));
  await vault.init();
  const analytics = { logEvent: jest.fn() } as unknown as ConstructorParameters<
    typeof ChainsService
  >[5];
  const interaction = {
    dispatchEvent: jest.fn(),
  } as unknown as ConstructorParameters<typeof ChainsService>[6];
  const chains = new ChainsService(
    new MemoryKVStore("cosmos-chains"),
    {
      kvStore: new MemoryKVStore("cosmos-migration"),
      updaterKVStore: new MemoryKVStore("cosmos-updater"),
    },
    [
      chain("cosmos-1"),
      chain("evm-1", ["eth-address-gen"], true),
      chain("cardano-preview", ["cardano"]),
      chain("cardano-mainnet", ["cardano"]),
      chain("cardano-unknown", ["cardano"]),
      chain("cardano-preprod"),
      chain("cardano-sanchonet", ["cardano"], true),
      bitcoin,
      starknet,
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    analytics,
    interaction,
    undefined
  );
  const ui = new ChainsUIService(new MemoryKVStore("cosmos-ui"), chains, vault);
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const service = new KeyRingService(
    new MemoryKVStore("cosmos-identity"),
    {
      kvStore: new MemoryKVStore("cosmos-old"),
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
  const id = await service.createMnemonicKeyRing(
    mnemonic,
    { account: 1, change: 0, addressIndex: 0 },
    "public-cosmos-wallet",
    "public-cosmos-password"
  );
  return {
    vault,
    chains,
    ui,
    service,
    mnemonicRing,
    id,
    analytics,
    interaction,
  };
}

import { KeyRingCosmosService } from "./service";
import { Env } from "@keplr-wallet/router";
import * as CSL from "@emurgo/cardano-serialization-lib-nodejs";
import { CardanoKeyContext } from "@keplr-wallet/cardano";
import { Hash, PubKeySecp256k1 } from "@keplr-wallet/crypto";
import { serializeSignDoc } from "@keplr-wallet/cosmos";
import {
  SignDoc,
  AuthInfo,
  TxBody,
} from "@keplr-wallet/proto-types/cosmos/tx/v1beta1/tx";
const origin = "https://public.example";
const env = { isInternalMsg: true } as Env;

describe("Cosmos entrances dispatch exact registered family", () => {
  let f: Awaited<ReturnType<typeof setup>>;
  let cosmos: KeyRingCosmosService;
  beforeAll(async () => {
    f = await setup();
    cosmos = new KeyRingCosmosService(
      f.chains,
      f.service,
      f.interaction,
      f.ui,
      f.analytics,
      {} as ConstructorParameters<typeof KeyRingCosmosService>[5],
      [origin],
      {}
    );
  });
  afterEach(() => jest.restoreAllMocks());
  it("actual public 24-word vault adapter dispatch before secp; CSL account1 preview oracle", async () => {
    const key = jest.spyOn(f.mnemonicRing, "getPubKey");
    const sign = jest.spyOn(f.mnemonicRing, "sign");
    await f.service.changeKeyRingName(
      f.id,
      "public-cosmos-wallet",
      JSON.stringify({ "cardano-preview": "public-preview" })
    );
    const result = await cosmos.getKey(f.id, "cardano-preview");
    const root = CSL.Bip32PrivateKey.from_bip39_entropy(
      Buffer.alloc(32),
      Buffer.alloc(0)
    );
    const account = root
      .derive(1852 + 0x80000000)
      .derive(1815 + 0x80000000)
      .derive(1 + 0x80000000);
    const payment = account.derive(0).derive(0).to_raw_key().to_public().hash();
    const stake = account.derive(2).derive(0).to_raw_key().to_public().hash();
    const expected = CSL.BaseAddress.new(
      0,
      CSL.StakeCredential.from_keyhash(payment),
      CSL.StakeCredential.from_keyhash(stake)
    )
      .to_address()
      .to_bech32();
    expect(result).toEqual({
      name: "public-preview",
      algo: "cardano_address_only",
      pubKey: new Uint8Array(),
      address: new Uint8Array(Buffer.from(expected)),
      bech32Address: expected,
      ethereumHexAddress: "",
      isNanoLedger: false,
      isKeystone: false,
    });
    expect(await cosmos.getKeySelected("cardano-preview")).toEqual(result);
    expect(key).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    // Lawful offline reads may target a nonselected identity.
    const second = await f.service.createMnemonicKeyRing(
      mnemonic,
      { account: 0, change: 0, addressIndex: 0 },
      "other-public",
      "public-cosmos-password"
    );
    await f.service.selectKeyRing(second);
    expect((await cosmos.getKey(f.id, "cardano-preview")).bech32Address).toBe(
      expected
    );
    await f.service.selectKeyRing(f.id);
  });
  it.each(["cardano-preprod", "cardano-sanchonet", "cardano-preview-1"])(
    "adapter resolver refuses non-Cardano registry family %s before SDK",
    (chainId) => {
      const derive = jest.spyOn(CardanoKeyContext, "derive");
      expect(() => f.service.cardano.getKey(chainId, f.id)).toThrow();
      expect(derive).not.toHaveBeenCalled();
    }
  );
  const routes = [
    "signAmino",
    "signAminoSelected",
    "signAminoPreAuthorized",
    "signAminoADR36",
    "signAminoADR36Selected",
    "signDirect",
    "signDirectSelected",
    "signDirectPreAuthorized",
    "signDirectAux",
    "signDirectAuxSelected",
    "signDirectWithMessages",
    "signDirectWithMessagesSelected",
    "signFigureMarketsAuth",
    "privilegeSignAminoWithdrawRewards",
    "privilegeSignAminoDelegate",
    "privilegeSignAminoExecuteCosmWasm",
    "requestSignEIP712CosmosTx_v0",
    "requestSignEIP712CosmosTx_v0_selected",
    "requestICNSAdr36Signatures",
    "requestICNSAdr36SignaturesSelected",
    "legacySignArbitraryInternal",
    "computeNotFinalizedKeyAddresses",
    "simulateTx",
    "verifyAminoADR36",
    "verifyAminoADR36Selected",
    "enableVaultsWithCosmosAddress",
  ] as const;
  it.each(routes)(
    "%s refuses Cardano before secp/adapter/approval",
    async (route) => {
      const key = jest.spyOn(f.mnemonicRing, "getPubKey");
      const sign = jest.spyOn(f.mnemonicRing, "sign");
      const adapter = jest.spyOn(f.service.cardano, "getKey");
      const generic = jest.spyOn(f.service, "sign");
      const c = "cardano-preview",
        id = f.id,
        signer = "unused";
      const amino = {
        chain_id: c,
        account_number: "0",
        sequence: "0",
        fee: { gas: "0", amount: [] },
        msgs: [],
        memo: "",
      };
      const direct = {
        chainId: c,
        accountNumber: "0",
        bodyBytes: new Uint8Array(),
        authInfoBytes: new Uint8Array(),
      };
      const aux = {} as Parameters<KeyRingCosmosService["signDirectAux"]>[5];
      const signature = {
        pub_key: { type: "tendermint/PubKeySecp256k1", value: "" },
        signature: "",
      };
      const eip = { types: {}, domain: {}, primaryType: "" };
      const calls = {
        signAmino: () =>
          cosmos.signAmino(env, origin, id, c, signer, amino, {}),
        signAminoSelected: () =>
          cosmos.signAminoSelected(env, origin, c, signer, amino, {}),
        signAminoPreAuthorized: () =>
          cosmos.signAminoPreAuthorized(origin, id, c, signer, amino),
        signAminoADR36: () =>
          cosmos.signAminoADR36(
            env,
            origin,
            id,
            c,
            signer,
            new Uint8Array(),
            {}
          ),
        signAminoADR36Selected: () =>
          cosmos.signAminoADR36Selected(
            env,
            origin,
            c,
            signer,
            new Uint8Array(),
            {}
          ),
        signDirect: () =>
          cosmos.signDirect(env, origin, id, c, signer, direct, {}),
        signDirectSelected: () =>
          cosmos.signDirectSelected(env, origin, c, signer, direct, {}),
        signDirectPreAuthorized: () =>
          cosmos.signDirectPreAuthorized(origin, id, c, signer, direct),
        signDirectAux: () =>
          cosmos.signDirectAux(env, origin, id, c, signer, aux, {}),
        signDirectAuxSelected: () =>
          cosmos.signDirectAuxSelected(env, origin, c, signer, aux, {}),
        signDirectWithMessages: () =>
          cosmos.signDirectWithMessages(env, origin, id, c, signer, [], {}),
        signDirectWithMessagesSelected: () =>
          cosmos.signDirectWithMessagesSelected(env, origin, c, signer, [], {}),
        signFigureMarketsAuth: () =>
          cosmos.signFigureMarketsAuth(env, origin, c, signer, ""),
        privilegeSignAminoWithdrawRewards: () =>
          cosmos.privilegeSignAminoWithdrawRewards(
            env,
            origin,
            c,
            signer,
            amino
          ),
        privilegeSignAminoDelegate: () =>
          cosmos.privilegeSignAminoDelegate(env, origin, c, signer, amino),
        privilegeSignAminoExecuteCosmWasm: () =>
          cosmos.privilegeSignAminoExecuteCosmWasm(
            env,
            origin,
            c,
            signer,
            amino
          ),
        requestSignEIP712CosmosTx_v0: () =>
          cosmos.requestSignEIP712CosmosTx_v0(
            env,
            id,
            origin,
            c,
            signer,
            eip,
            amino,
            {}
          ),
        requestSignEIP712CosmosTx_v0_selected: () =>
          cosmos.requestSignEIP712CosmosTx_v0_selected(
            env,
            origin,
            c,
            signer,
            eip,
            amino,
            {}
          ),
        requestICNSAdr36Signatures: () =>
          cosmos.requestICNSAdr36Signatures(env, origin, id, c, "", "", "", []),
        requestICNSAdr36SignaturesSelected: () =>
          cosmos.requestICNSAdr36SignaturesSelected(
            env,
            origin,
            c,
            "",
            "",
            "",
            []
          ),
        legacySignArbitraryInternal: () =>
          cosmos.legacySignArbitraryInternal(c, ""),
        computeNotFinalizedKeyAddresses: () =>
          cosmos.computeNotFinalizedKeyAddresses(id, c),
        simulateTx: () => cosmos.simulateTx(id, c, [], { amount: [] }),
        verifyAminoADR36: () =>
          cosmos.verifyAminoADR36(id, c, signer, new Uint8Array(), signature),
        verifyAminoADR36Selected: () =>
          cosmos.verifyAminoADR36Selected(
            c,
            signer,
            new Uint8Array(),
            signature
          ),
        enableVaultsWithCosmosAddress: () =>
          cosmos.enableVaultsWithCosmosAddress(c, signer),
      };
      await expect(calls[route]()).rejects.toThrow(
        "Cosmos operation is not supported for cardano"
      );
      for (const spy of [key, sign, adapter, generic])
        expect(spy).not.toHaveBeenCalled();
    }
  );
  it.each([
    "cosmos-2",
    "missing",
    "cardano-unknown",
    "cardano-preprod",
    "cardano-preview-1",
    bitcoin.chainId,
    starknet.chainId,
  ])("getKey rejects %s without secp", async (c) => {
    const key = jest.spyOn(f.mnemonicRing, "getPubKey");
    await expect(cosmos.getKey(f.id, c)).rejects.toThrow(
      /unsupported chain family|Cosmos operation is not supported/
    );
    expect(key).not.toHaveBeenCalled();
  });
  it("ICNS rejects Cardano address-chain before main Cosmos derivation", async () => {
    const key = jest.spyOn(f.mnemonicRing, "getPubKey");
    await expect(
      cosmos.requestICNSAdr36Signatures(
        env,
        origin,
        f.id,
        "cosmos-1",
        "",
        "",
        "",
        ["cardano-preview"]
      )
    ).rejects.toThrow("Cosmos operation is not supported for cardano");
    expect(key).not.toHaveBeenCalled();
  });
  it.each(["cosmos-1", "evm-1"])(
    "%s upstream Key shape and real Amino/direct preauthorized signatures",
    async (c) => {
      const key = await cosmos.getKey(f.id, c);
      expect(Object.keys(key).sort()).toEqual(
        [
          "name",
          "algo",
          "pubKey",
          "address",
          "bech32Address",
          "ethereumHexAddress",
          "isNanoLedger",
          "isKeystone",
        ].sort()
      );
      expect(key.algo).toBe(c === "evm-1" ? "ethsecp256k1" : "secp256k1");
      expect(key.pubKey.length).toBe(33);
      const pub = new PubKeySecp256k1(key.pubKey);
      expect(key.address).toEqual(
        c === "evm-1" ? pub.getEthAddress() : pub.getCosmosAddress()
      );
      const amino = {
        chain_id: c,
        account_number: "0",
        sequence: "0",
        fee: { gas: "1", amount: [] },
        msgs: [],
        memo: "public",
      };
      const signed = await cosmos.signAminoPreAuthorized(
        origin,
        f.id,
        c,
        key.bech32Address,
        amino
      );
      const hash = c === "evm-1" ? Hash.keccak256 : Hash.sha256;
      expect(
        pub.verifyDigest32(
          hash(serializeSignDoc(signed.signed)),
          Buffer.from(signed.signature.signature, "base64")
        )
      ).toBe(true);
      const doc = {
        chainId: c,
        accountNumber: "0",
        bodyBytes: TxBody.encode({
          messages: [],
          memo: "",
          timeoutHeight: "0",
          extensionOptions: [],
          nonCriticalExtensionOptions: [],
        }).finish(),
        authInfoBytes: AuthInfo.encode({
          signerInfos: [
            { sequence: "0", publicKey: undefined, modeInfo: undefined },
          ],
          fee: undefined,
        }).finish(),
      };
      const direct = await cosmos.signDirectPreAuthorized(
        origin,
        f.id,
        c,
        key.bech32Address,
        doc
      );
      expect(
        pub.verifyDigest32(
          hash(SignDoc.encode(doc).finish()),
          Buffer.from(direct.signature.signature, "base64")
        )
      ).toBe(true);
      expect(direct.signed.accountNumber.toString()).toBe("0");
    }
  );
});
