/**
 * Production mobile boundary proof for the native Cardano entry. It loads the
 * real index.native composition, the real message classes through the shared
 * router registry, and a controlled router/transport. No Cardano SDK module
 * may load: ./key-context resolves to the native SDK-free leaf here.
 */
import { Router } from "@keplr-wallet/router";
import type { ChainsService } from "../chains/service";
import type { VaultService } from "../vault";
import {
  CardanoService,
  CardanoVaultAdapter,
  IsCardanoReadyMsg,
  initCardano,
} from "./index.native";
import { GetBlockfrostCredentialsMsg } from "./messages";
import { GetCardanoTxHistoryMsg } from "./messages";
import { SetBlockfrostCredentialsMsg } from "./messages";
import { CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE } from "./key-context.native";

jest.mock("./key-context", () => require("./key-context.native"));

class ControlledRouter extends Router {
  constructor(internal: boolean) {
    super(() => ({ isInternalMsg: internal } as never));
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  protected attachHandler(): void {}
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  protected detachHandler(): void {}
  public async dispatch(wire: {
    type: string;
    msg: Record<string, unknown>;
  }): Promise<unknown> {
    return this.handleMessage(wire, {} as never);
  }
}

const CARDANO_CHAIN = "cardano-preview";

function makeNativeService(getRuntimeContext: jest.Mock) {
  const vault = {
    isLocked: false,
    getVault: jest.fn(),
    getVaults: jest.fn(() => []),
    decrypt: jest.fn(),
    patchInsensitiveToVault: jest.fn(),
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    captureOperationGuard: () => () => {},
  };
  const keyRing = {
    selectedVaultId: "vault-1",
    identityRevision: 0,
  };
  const chains = { getRuntimeContext };
  return {
    vault,
    keyRing,
    service: new CardanoService(
      vault as unknown as VaultService,
      keyRing as never,
      chains as unknown as ChainsService
    ),
  };
}

async function nativeRouter(internal: boolean, getRuntimeContext: jest.Mock) {
  const router = new ControlledRouter(internal);
  await router.listen("test");
  const fixtures = makeNativeService(getRuntimeContext);
  initCardano(router, fixtures.service);
  return { router, ...fixtures };
}

it("internal readiness reports false on native without any SDK or vault work", async () => {
  const getRuntimeContext = jest
    .fn()
    .mockResolvedValue({ snapshot: { chainId: CARDANO_CHAIN, revision: 1 } });
  const { router, vault, keyRing } = await nativeRouter(
    true,
    getRuntimeContext
  );
  await expect(
    router.dispatch({ type: IsCardanoReadyMsg.type(), msg: {} })
  ).resolves.toBe(false);
  expect(vault.decrypt).not.toHaveBeenCalled();
  expect(vault.getVault).not.toHaveBeenCalled();
  expect(keyRing.selectedVaultId).toBe("vault-1");
});

it.each([
  {
    cls: GetCardanoTxHistoryMsg,
    msg: { chainId: CARDANO_CHAIN, visible: true },
  },
  {
    cls: GetBlockfrostCredentialsMsg,
    msg: { chainId: CARDANO_CHAIN, network: "preview" },
  },
  {
    cls: SetBlockfrostCredentialsMsg,
    msg: { chainId: CARDANO_CHAIN, network: "preview", useCustomKey: false },
  },
])(
  "non-readiness route %p rejects with the stable unavailable error before secret, credential, network or history work",
  async ({ cls, msg }) => {
    const getRuntimeContext = jest.fn();
    const { router, vault } = await nativeRouter(true, getRuntimeContext);
    await expect(router.dispatch({ type: cls.type(), msg })).rejects.toThrow(
      CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE
    );
    expect(vault.decrypt).not.toHaveBeenCalled();
    expect(vault.getVault).not.toHaveBeenCalled();
    expect(vault.patchInsensitiveToVault).not.toHaveBeenCalled();
    expect(getRuntimeContext).not.toHaveBeenCalled();
  }
);

it("external requests are rejected by the shared internal-only check", async () => {
  const getRuntimeContext = jest.fn();
  const { router } = await nativeRouter(false, getRuntimeContext);
  await expect(
    router.dispatch({ type: IsCardanoReadyMsg.type(), msg: {} })
  ).rejects.toThrow("only supported for internal requests");
});

it("native init propagates authority hydration failure from ChainsService", async () => {
  const getRuntimeContext = jest
    .fn()
    .mockRejectedValue(new Error("authority hydration failed"));
  const { service } = makeNativeService(getRuntimeContext);
  await expect(service.init()).rejects.toThrow("authority hydration failed");
  expect(getRuntimeContext).toHaveBeenCalledTimes(1);
});

it("native init after dispose performs no SDK work", async () => {
  const getRuntimeContext = jest
    .fn()
    .mockResolvedValue({ snapshot: { chainId: CARDANO_CHAIN, revision: 1 } });
  const { service } = makeNativeService(getRuntimeContext);
  service.dispose();
  await expect(service.init()).rejects.toThrow("Cardano service disposed");
});

it("native vault adapter reports capability unsupported regardless of portable metadata and rejects getKey before vault decryption", async () => {
  const decrypt = jest.fn(() => {
    throw new Error("secret access must not happen");
  });
  const vaultService = {
    getVault: jest.fn(() => ({
      id: "vault-1",
      insensitive: {
        keyRingType: "mnemonic",
        bip44Path: { account: 0 },
        cardano: { version: 1, capability: "supported", mnemonicLength: 24 },
      },
      sensitive: {},
    })),
    decrypt,
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    captureOperationGuard: () => () => {},
  };
  const adapter = new CardanoVaultAdapter(
    vaultService as unknown as VaultService,
    (chainId) => ({ chainId, features: ["cardano"] })
  );
  expect(adapter.capability("vault-1")).toBe("unsupported");
  expect(() => adapter.getKey(CARDANO_CHAIN, "vault-1")).toThrow(
    CARDANO_RUNTIME_UNAVAILABLE_ON_MOBILE
  );
  expect(decrypt).not.toHaveBeenCalled();
});
