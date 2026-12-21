// This unit suite replaces the SDK graph. Cache/metadata exports now share the
// platform loader, so preserve that boundary without loading real hardware code.
jest.mock("@cardano-sdk/web-extension", () => ({
  createPersistentCacheStorage: jest.fn(),
}));
jest.mock("@cardano-sdk/tx-construction", () => ({ CIP20: {} }));

jest.mock("@cardano-sdk/crypto", () => ({
  SodiumBip32Ed25519: {
    create: jest.fn(async () => ({})),
  },
}));

jest.mock("@cardano-sdk/key-management", () => ({
  InMemoryKeyAgent: {
    fromBip39MnemonicWords: jest.fn(async () => ({
      chainId: { networkMagic: 2 },
      deriveAddress: jest.fn(),
      derivePublicKey: jest.fn(),
      signTransaction: jest.fn(),
    })),
  },
  util: {
    createAsyncKeyAgent: jest.fn((agent) => agent),
    createBip32Ed25519Witnesser: jest.fn(() => ({})),
  },
  Bip32Account: {
    fromAsyncKeyAgent: jest.fn(async () => ({})),
  },
}));

jest.mock("@cardano-sdk/core", () => ({
  Cardano: {
    ChainIds: {
      Mainnet: { networkMagic: 1 },
      Preprod: { networkMagic: 2 },
      Preview: { networkMagic: 3 },
      Sanchonet: { networkMagic: 4 },
    },
  },
}));

const mockShutdown = jest.fn();
const mockDisposeProviders = jest.fn();
const mockCreatePersonalWallet = jest.fn(() => ({
  shutdown: mockShutdown,
}));

jest.mock("@cardano-sdk/wallet", () => ({
  createPersonalWallet: (...args: unknown[]) =>
    (mockCreatePersonalWallet as (...a: unknown[]) => unknown)(...args),
  storage: {
    createInMemoryWalletStores: jest.fn(() => ({})),
  },
  DEFAULT_POLLING_CONFIG: { interval: 1000 },
}));

jest.mock("./wallet/lib/providers", () => ({
  createBlockfrostProviders: jest.fn(() => ({
    dispose: mockDisposeProviders,
    assetProvider: {},
    networkInfoProvider: {},
    txSubmitProvider: {},
    stakePoolProvider: {},
    utxoProvider: {},
    chainHistoryProvider: {},
    rewardAccountInfoProvider: {},
    rewardsProvider: {},
    addressDiscovery: {},
  })),
}));

import { CardanoWalletManager } from "./wallet-manager";

const mnemonicWords = [
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "abandon",
  "about",
];

describe("CardanoWalletManager blockfrostConfig injection", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env["BLOCKFROST_PROJECT_ID_PREPROD"];
    delete process.env["BLOCKFROST_API_KEY"];
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("returns provider_unavailable without throw when blockfrostConfig is null", async () => {
    const manager = await CardanoWalletManager.create({
      mnemonicWords,
      network: "preprod",
      blockfrostConfig: null,
    });

    expect(manager.getRuntimeStatus()).toBe("provider_unavailable");
    expect(manager.hasWallet()).toBe(false);
  });

  it("uses injected blockfrostConfig when provided", async () => {
    const createFullWalletSpy = jest
      .spyOn(CardanoWalletManager as any, "createFullWallet")
      .mockResolvedValue({
        wallet: { id: "wallet" },
        providers: { chainHistoryProvider: {} },
      });

    const manager = await CardanoWalletManager.create({
      mnemonicWords,
      network: "preprod",
      blockfrostConfig: {
        baseUrl: "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: "custom-project-id",
      },
    });

    expect(createFullWalletSpy).toHaveBeenCalledWith(
      {
        baseUrl: "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: "custom-project-id",
      },
      expect.anything(),
      expect.any(Boolean),
      "preprod",
      expect.objectContaining({
        createdBy: "unknown",
        runtimeInstanceId: expect.stringMatching(/^cad_rt_/),
      })
    );
    expect(manager.getRuntimeStatus()).toBe("ready");
    expect(manager.hasWallet()).toBe(true);

    createFullWalletSpy.mockRestore();
  });

  it("returns provider_unavailable for whitespace-only injected projectId", async () => {
    const createFullWalletSpy = jest.spyOn(
      CardanoWalletManager as any,
      "createFullWallet"
    );

    const manager = await CardanoWalletManager.create({
      mnemonicWords,
      network: "preprod",
      blockfrostConfig: {
        baseUrl: "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: "   ",
      },
    });

    expect(createFullWalletSpy).not.toHaveBeenCalled();
    expect(manager.getRuntimeStatus()).toBe("provider_unavailable");
    expect(manager.hasWallet()).toBe(false);

    createFullWalletSpy.mockRestore();
  });

  it("uses built-in env config when blockfrostConfig is undefined", async () => {
    process.env["BLOCKFROST_PROJECT_ID_PREPROD"] = "builtin-preprod-key";
    const createFullWalletSpy = jest
      .spyOn(CardanoWalletManager as any, "createFullWallet")
      .mockResolvedValue({
        wallet: { id: "wallet" },
        providers: { chainHistoryProvider: {} },
      });

    await CardanoWalletManager.create({
      mnemonicWords,
      network: "preprod",
    });

    expect(createFullWalletSpy).toHaveBeenCalledWith(
      {
        baseUrl: "https://cardano-preprod.blockfrost.io/api/v0",
        projectId: "builtin-preprod-key",
      },
      expect.anything(),
      expect.any(Boolean),
      "preprod",
      expect.objectContaining({
        createdBy: "unknown",
        runtimeInstanceId: expect.stringMatching(/^cad_rt_/),
      })
    );

    createFullWalletSpy.mockRestore();
  });
});
