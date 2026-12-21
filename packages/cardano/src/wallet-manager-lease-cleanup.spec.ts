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

import { Bip32Account } from "@cardano-sdk/key-management";
import { CardanoWalletManager } from "./wallet-manager";
import {
  CardanoRuntimeInactiveError,
  createCardanoRuntimeLease,
} from "./runtime-lease";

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

describe("CardanoWalletManager lease cleanup", () => {
  const previousTelemetry = process.env["CARDANO_RUNTIME_TELEMETRY"];

  beforeEach(() => {
    jest.clearAllMocks();
    // Guard must work with debug telemetry disabled.
    process.env["CARDANO_RUNTIME_TELEMETRY"] = "0";
    mockCreatePersonalWallet.mockImplementation(() => ({
      shutdown: mockShutdown,
    }));
  });

  afterAll(() => {
    if (previousTelemetry === undefined) {
      delete process.env["CARDANO_RUNTIME_TELEMETRY"];
    } else {
      process.env["CARDANO_RUNTIME_TELEMETRY"] = previousTelemetry;
    }
  });

  it("shutdowns personal wallet when lease is revoked after createPersonalWallet", async () => {
    const state = {
      chainId: "cardano-preprod" as string | null,
      revision: 1 as number | null,
      generation: 1,
    };
    const lease = createCardanoRuntimeLease({
      chainId: "cardano-preprod",
      authorityRevision: 1,
      runtimeGeneration: 1,
      authority: {
        getChainId: () => state.chainId,
        getRevision: () => state.revision,
        getRuntimeGeneration: () => state.generation,
      },
    });

    mockCreatePersonalWallet.mockImplementation(() => {
      // Authority moved immediately after wallet construction.
      lease.revoke("authority_commit");
      state.generation = 2;
      state.chainId = "fetchhub-4";
      state.revision = 2;
      return { shutdown: mockShutdown };
    });

    await expect(
      CardanoWalletManager.create({
        mnemonicWords,
        network: "preprod",
        blockfrostConfig: {
          baseUrl: "https://cardano-preprod.blockfrost.io/api/v0",
          projectId: "test-project-id",
        },
        runtimeLease: lease,
        chainId: "cardano-preprod",
        runtimeGeneration: 1,
        ownerSwitchGeneration: 1,
      })
    ).rejects.toBeInstanceOf(CardanoRuntimeInactiveError);

    expect(mockCreatePersonalWallet).toHaveBeenCalledTimes(1);
    expect(mockShutdown).toHaveBeenCalledTimes(1);
    expect(mockDisposeProviders).toHaveBeenCalledTimes(1);
  });
});

test("dispose cancels reconnect timer, removes all listeners, closes once even if shutdown throws", () => {
  jest.useFakeTimers();
  const listeners = new Map<string, (...args: any[]) => void>();
  const ws = {
    on: jest.fn((event, listener) => listeners.set(event, listener)),
    off: jest.fn((event) => listeners.delete(event)),
    connect: jest.fn(),
    close: jest.fn(),
  };
  const shutdown = jest.fn(() => {
    throw new Error("public shutdown fault");
  });
  const manager = new (CardanoWalletManager as any)({ shutdown }, {}, ws);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const lateDisconnect = listeners.get("disconnect")!;
    lateDisconnect();
    expect(jest.getTimerCount()).toBe(1);
    manager.dispose();
    manager.dispose();
    lateDisconnect();
    jest.runOnlyPendingTimers();
    expect(ws.connect).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(ws.close).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
    jest.useRealTimers();
  }
});

describe("provider resource ownership through manager", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreatePersonalWallet.mockImplementation(() => ({
      shutdown: mockShutdown,
    }));
  });
  const create = () =>
    CardanoWalletManager.create({
      mnemonicWords,
      network: "preview",
      blockfrostConfig: {
        baseUrl: "https://provider.invalid",
        projectId: "public",
      },
    });
  test("normal dispose releases providers exactly once", async () => {
    const manager = await create();
    manager.dispose();
    manager.dispose();
    expect(mockDisposeProviders).toHaveBeenCalledTimes(1);
    expect(mockShutdown).toHaveBeenCalledTimes(1);
  });
  test("failure before personal wallet creation releases providers", async () => {
    (Bip32Account.fromAsyncKeyAgent as jest.Mock).mockRejectedValueOnce(
      new Error("public account failure")
    );
    await expect(create()).rejects.toThrow("public account failure");
    expect(mockDisposeProviders).toHaveBeenCalledTimes(1);
    expect(mockCreatePersonalWallet).not.toHaveBeenCalled();
  });
  test("personal wallet constructor failure releases providers", async () => {
    mockCreatePersonalWallet.mockImplementationOnce(() => {
      throw new Error("public wallet failure");
    });
    await expect(create()).rejects.toThrow("public wallet failure");
    expect(mockDisposeProviders).toHaveBeenCalledTimes(1);
  });
});
