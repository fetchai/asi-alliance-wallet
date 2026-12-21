import { webcrypto } from "crypto";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { VaultService } from "../vault/service";
import { KeyRingService } from "./service";
import { KeyRingMnemonicService } from "../keyring-mnemonic/service";
import { networks } from "bitcoinjs-lib";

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
  const vault = new VaultService(new MemoryKVStore("keyring-vault"));
  await vault.init();
  const analytics = { logEvent: jest.fn() } as unknown as ConstructorParameters<
    typeof ChainsService
  >[5];
  const interaction = {
    dispatchEvent: jest.fn(),
  } as unknown as ConstructorParameters<typeof ChainsService>[6];
  const chains = new ChainsService(
    new MemoryKVStore("keyring-chains"),
    {
      kvStore: new MemoryKVStore("keyring-migration"),
      updaterKVStore: new MemoryKVStore("keyring-updater"),
    },
    [
      chain("cosmos-1"),
      chain("evm-1", ["eth-address-gen"], true),
      chain("cardano-preview", ["cardano"]),
      chain("cardano-mainnet", ["cardano"]),
      chain("cardano-unknown", ["cardano"]),
      chain("cardano-preprod"),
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
    new MemoryKVStore("keyring-ui"),
    chains,
    vault
  );
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const service = new KeyRingService(
    new MemoryKVStore("keyring-identity"),
    {
      kvStore: new MemoryKVStore("keyring-old"),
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
    "public-keyring-wallet",
    "public-keyring-password"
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

import { Hash } from "@keplr-wallet/crypto";

describe("exact registered keyring family boundary", () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => {
    f = await setup();
  });
  afterEach(() => jest.restoreAllMocks());
  const entrances = [
    "getPubKey",
    "getPubKeySelected",
    "getPubKeyWithNotFinalizedCoinType",
    "sign",
    "signSelected",
    "needKeyCoinTypeFinalize",
    "finalizeKeyCoinType",
    "getPubKeyWithVault",
    "signWithVault",
    "getPubKeyBitcoin",
    "getPubKeyStarknet",
    "getPubKeyBitcoinWithVault",
    "getStarknetPubKeyWithVault",
    "signPsbt",
    "signPsbtWithVault",
  ] as const;
  it.each(entrances)(
    "%s rejects Cardano before key implementation entry",
    async (route) => {
      const key = jest.spyOn(f.mnemonicRing, "getPubKey");
      const sign = jest.spyOn(f.mnemonicRing, "sign");
      const btc = jest.spyOn(f.mnemonicRing, "getPubKeyBitcoin");
      const psbt = jest.spyOn(f.mnemonicRing, "signPsbt");
      const v = f.vault.getVault("keyRing", f.id)!;
      const original = JSON.stringify(v.insensitive);
      const info = f.chains.getModularChainInfoOrThrow("cardano-preview");
      const data = new Uint8Array(32);
      const calls = {
        getPubKey: () => f.service.getPubKey(info.chainId, f.id),
        getPubKeySelected: () => f.service.getPubKeySelected(info.chainId),
        getPubKeyWithNotFinalizedCoinType: () =>
          f.service.getPubKeyWithNotFinalizedCoinType(
            info.chainId,
            f.id,
            44,
            118
          ),
        sign: () => f.service.sign(info.chainId, f.id, data, "sha256"),
        signSelected: () =>
          f.service.signSelected(info.chainId, data, "sha256"),
        needKeyCoinTypeFinalize: () =>
          f.service.needKeyCoinTypeFinalize(f.id, info.chainId),
        finalizeKeyCoinType: () =>
          f.service.finalizeKeyCoinType(f.id, info.chainId, 118),
        getPubKeyWithVault: () =>
          f.service.getPubKeyWithVault(v, 44, 118, info),
        signWithVault: () =>
          f.service.signWithVault(v, 44, 118, data, "sha256", info),
        getPubKeyBitcoin: () =>
          f.service.getPubKeyBitcoin(info.chainId, f.id, networks.bitcoin),
        getPubKeyStarknet: () =>
          f.service.getPubKeyStarknet(info.chainId, f.id),
        getPubKeyBitcoinWithVault: () =>
          f.service.getPubKeyBitcoinWithVault(
            v,
            44,
            118,
            networks.bitcoin,
            info
          ),
        getStarknetPubKeyWithVault: () =>
          f.service.getStarknetPubKeyWithVault(v, info),
        signPsbt: () =>
          f.service.signPsbt(
            info.chainId,
            f.id,
            {} as Parameters<KeyRingService["signPsbt"]>[2],
            [],
            networks.bitcoin
          ),
        signPsbtWithVault: () =>
          f.service.signPsbtWithVault(
            v,
            44,
            118,
            {} as Parameters<KeyRingService["signPsbtWithVault"]>[3],
            [],
            networks.bitcoin,
            info
          ),
      };
      await expect(
        Promise.resolve().then<unknown>(calls[route])
      ).rejects.toThrow("Cardano does not support secp key operations");
      for (const spy of [key, sign, btc, psbt])
        expect(spy).not.toHaveBeenCalled();
      expect(
        JSON.stringify(f.vault.getVault("keyRing", f.id)!.insensitive)
      ).toBe(original);
    }
  );
  it.each([
    "cosmos-2",
    "missing",
    "cardano-unknown",
    "cardano-preprod",
    "cardano-preview-1",
  ])(
    "fails closed for %s including legacy identifier alias",
    async (chainId) => {
      const key = jest.spyOn(f.mnemonicRing, "getPubKey");
      await expect(
        Promise.resolve().then(() => f.service.getPubKey(chainId, f.id))
      ).rejects.toThrow("Unregistered or unsupported chain family");
      await expect(
        f.service.sign(chainId, f.id, new Uint8Array(32), "sha256")
      ).rejects.toThrow("Unregistered or unsupported chain family");
      expect(() => f.service.needKeyCoinTypeFinalize(f.id, chainId)).toThrow(
        "Unregistered or unsupported chain family"
      );
      expect(key).not.toHaveBeenCalled();
    }
  );
  it.each(["cosmos-1", "evm-1", bitcoin.chainId, starknet.chainId])(
    "retains actual upstream secp derivation/sign/finalization for %s",
    async (chainId) => {
      const data = Uint8Array.from([1, 2, 3]);
      const key = await f.service.getPubKey(chainId, f.id);
      const signature = await f.service.sign(chainId, f.id, data, "sha256");
      expect(
        key.verifyDigest32(
          Hash.sha256(data),
          new Uint8Array([...signature.r, ...signature.s])
        )
      ).toBe(true);
      expect(f.service.needKeyCoinTypeFinalize(f.id, chainId)).toBe(false);
      if (chainId === bitcoin.chainId)
        expect(
          (
            await f.service.getPubKeyBitcoin(chainId, f.id, networks.bitcoin)
          ).toBytes().length
        ).toBeGreaterThan(0);
      if (chainId === starknet.chainId)
        expect(() => f.service.getPubKeyStarknet(chainId, f.id)).toThrow(
          "doesn't support 'getPubKeyStarknet'"
        );
    }
  );
  it("direct vault helper uses canonical registered metadata", async () => {
    const info = f.chains.getModularChainInfoOrThrow("cosmos-1");
    if (!("cosmos" in info)) throw new Error("fixture");
    const spy = jest.spyOn(f.mnemonicRing, "getPubKey");
    await f.service.getPubKeyWithVault(
      f.vault.getVault("keyRing", f.id)!,
      44,
      118,
      {
        ...info,
        cosmos: { ...info.cosmos, features: ["cardano"] },
      }
    );
    expect(spy.mock.calls[0][0].id).toBe(f.id);
    // The keyring implementation receives only canonical registry metadata.
    expect((spy.mock.calls[0] as unknown[])[3]).toEqual(info);
  });
});
