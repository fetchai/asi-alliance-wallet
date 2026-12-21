/**
 * Permission readiness semantics.
 *
 * Everything under test is the real implementation unless marked "fixture":
 *   PermissionInteractiveService, PermissionService, InteractionService,
 *   ChainsService, KeyRingCosmosService, the real keyring-cosmos and chains
 *   `init` + handlers, and the real ExtensionGuards over a real Router.
 *
 * Boundary fixtures:
 *   - KeyRingService: keyRingStatus / ensureUnlockInteractive / getKeyInfos /
 *     getKeyInfo / selectedVaultId
 *   - browser.tabs.create (register-page transport)
 *   - event requester and side panel (side panel disabled)
 */
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import {
  Env,
  EthereumProviderRpcError,
  Message,
  Router,
} from "@keplr-wallet/router";
import { webcrypto } from "crypto";
import type { ChainInfo } from "@keplr-wallet/types";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import { init as initChains } from "../chains/init";
import { GetChainInfosWithoutEndpointsMsg } from "../chains/messages";
import { ChainsService } from "../chains";
import { InteractionService } from "../interaction";
import { getHandler } from "../keyring-cosmos/handler";
import { init as initKeyringCosmos } from "../keyring-cosmos/init";
import {
  GetCosmosKeysForEachVaultSettledMsg,
  ListCosmosAccountsMsg,
} from "../keyring-cosmos/messages";
import { KeyRingCosmosService } from "../keyring-cosmos/service";
import { KeyRingService } from "../keyring";
import { getBasicAccessPermissionType, PermissionService } from "../permission";
import { PermissionInteractiveService } from "./service";

const INTERNAL_SENDER = "permission-internal";
const DAPP_ORIGIN = "https://dapp.example";
const DAPP_URL = "https://dapp.example/page";
const REGISTER_URL = "/popup.html#/register";

interface PermissionOptionsLike {
  isForEVM?: boolean;
  isForStarknet?: boolean;
  isForBitcoin?: boolean;
  permissionTypeForMessage?: string;
}

interface PermissionDataLike {
  chainIds: string[];
  type: string;
  origins: string[];
  options?: PermissionOptionsLike;
}

interface CapturedInteraction {
  uri: string;
  data: { id: string; uri: string; data: PermissionDataLike };
}

const chain = (
  chainId: string,
  features: string[] = [],
  evmId?: number
): ChainInfo => {
  const currency = {
    coinDenom: "TEST",
    coinMinimalDenom: "utest",
    coinDecimals: 6,
  };
  return {
    chainId,
    chainName: chainId,
    features,
    rpc: "https://rpc.invalid.example",
    rest: "https://rest.invalid.example",
    bip44: { coinType: 118 },
    bech32Config: Bech32Address.defaultBech32Config("test"),
    currencies: [currency],
    stakeCurrency: currency,
    feeCurrencies: [currency],
    ...(evmId === undefined
      ? {}
      : { evm: { chainId: evmId, rpc: "https://evm.invalid.example" } }),
  };
};

type KeyringState = "empty" | "locked" | "unlocked";

const keyringFixture = (initial: KeyringState) => {
  const state = { status: initial as KeyringState };
  const unlock = jest.fn(async () => {
    state.status = "unlocked";
  });
  const service = {
    get keyRingStatus(): KeyringState {
      return state.status;
    },
    ensureUnlockInteractive: unlock,
    getKeyInfos: () => (state.status === "empty" ? [] : [{ id: "vault-1" }]),
    getKeyInfo: (id: string) =>
      id ? { id, insensitive: { keyRingType: "mnemonic" } } : undefined,
    selectedVaultId: "vault-1",
  };
  return {
    service: service as unknown as KeyRingService,
    state,
    unlock,
  };
};

class C2Router extends Router {
  readonly captured: CapturedInteraction[] = [];

  constructor() {
    super((sender) => ({
      sender,
      isInternalMsg: sender.id === INTERNAL_SENDER,
      requestInteraction: (uri, msg) => {
        this.captured.push({
          uri,
          data: (msg as unknown as { data: CapturedInteraction["data"] }).data,
        });
        return new Promise<never>(() => {
          /* Interaction stays open until the test approves or rejects it. */
        });
      },
    }));
    this.addGuard(ExtensionGuards.checkOriginIsValid);
    this.addGuard(ExtensionGuards.checkMessageIsInternal);
  }

  protected attachHandler(): void {
    return undefined;
  }

  protected detachHandler(): void {
    return undefined;
  }

  send(
    msg: Message<unknown>,
    internal: boolean,
    senderUrl: string = DAPP_URL,
    origin = DAPP_ORIGIN
  ): Promise<unknown> {
    return this.handleMessage(
      {
        type: msg.type(),
        msg: { ...JSON.parse(JSON.stringify(msg)), origin },
      },
      { id: internal ? INTERNAL_SENDER : "external-page", url: senderUrl }
    ) as Promise<unknown>;
  }
}

const directEnv = (
  internal: boolean,
  captured: CapturedInteraction[]
): Env => ({
  sender: {
    id: internal ? INTERNAL_SENDER : "external-page",
    url: DAPP_URL,
  },
  isInternalMsg: internal,
  requestInteraction: (uri, msg) => {
    captured.push({
      uri,
      data: (msg as unknown as { data: CapturedInteraction["data"] }).data,
    });
    return new Promise<never>(() => {
      /* Interaction stays open until the test approves or rejects it. */
    });
  },
});

const awaitInteractions = async (
  captured: CapturedInteraction[],
  expected: number
): Promise<void> => {
  for (let i = 0; i < 200 && captured.length < expected; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (captured.length < expected) {
    throw new Error(
      `expected ${expected} captured interaction(s), got ${captured.length}`
    );
  }
};

interface C2Fixture {
  router: C2Router;
  permission: PermissionService;
  permissionInteractive: PermissionInteractiveService;
  interaction: InteractionService;
  cosmosService: KeyRingCosmosService;
  keyring: { state: { status: KeyringState }; unlock: jest.Mock };
  tabsCreate: jest.Mock;
}

const fixture = (initial: KeyringState): C2Fixture => {
  const requester = { sendMessage: jest.fn().mockResolvedValue(undefined) };
  const interaction = new InteractionService(requester, {
    getIsEnabled: () => false,
  } as never);
  const chains = new ChainsService(
    new MemoryKVStore(`permission-${initial}-kv`),
    {
      kvStore: new MemoryKVStore(`permission-${initial}-migration`),
      updaterKVStore: new MemoryKVStore(`permission-${initial}-updater`),
    },
    [
      chain("cosmos-1"),
      chain("eip155:1", ["evm"], 1),
      chain("eip155:137", ["evm"], 137),
    ],
    [],
    {
      organizationName: "public",
      repoName: "unused",
      branchName: "unused",
    },
    { logEventIgnoreError: () => undefined } as never,
    interaction,
    undefined
  );
  const permission = new PermissionService(
    new MemoryKVStore(`permission-${initial}-permission`),
    [],
    interaction,
    chains
  );
  const keyring = keyringFixture(initial);
  const cosmosService = new KeyRingCosmosService(
    chains,
    keyring.service,
    interaction,
    {} as never,
    {} as never,
    {} as never,
    [],
    {}
  );
  const permissionInteractive = new PermissionInteractiveService(
    new MemoryKVStore(`permission-${initial}-interactive`),
    permission,
    keyring.service,
    chains
  );
  const tabsCreate = jest.fn(async () => ({}));
  (globalThis as any).browser = { tabs: { create: tabsCreate } };
  const router = new C2Router();
  initKeyringCosmos(router, cosmosService, permissionInteractive);
  initChains(router, chains, permission, permissionInteractive);
  return {
    router,
    permission,
    permissionInteractive,
    interaction,
    cosmosService,
    keyring,
    tabsCreate,
  };
};

const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
const browserDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "browser"
);

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
});

afterAll(() => {
  if (cryptoDescriptor) {
    Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "crypto");
  }
  if (browserDescriptor) {
    Object.defineProperty(globalThis, "browser", browserDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "browser");
  }
});

describe("permission readiness", () => {
  it("trusted internal empty-keyring ensureEnabled is a no-op (no unlock/register/permission)", async () => {
    const fx = fixture("empty");
    const captured: CapturedInteraction[] = [];
    await expect(
      fx.permissionInteractive.ensureEnabled(
        directEnv(true, captured),
        ["cosmos-1"],
        DAPP_ORIGIN
      )
    ).resolves.toBeUndefined();
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.tabsCreate).not.toHaveBeenCalled();
    expect(captured).toHaveLength(0);
    expect(
      fx.permission.getOriginPermittedChains(
        DAPP_ORIGIN,
        getBasicAccessPermissionType()
      )
    ).toEqual([]);
  });

  it("trusted internal empty ListCosmosAccounts resolves [] with zero side effects", async () => {
    const fx = fixture("empty");
    await expect(
      fx.router.send(new ListCosmosAccountsMsg("cosmos-1"), true)
    ).resolves.toEqual([]);
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.tabsCreate).not.toHaveBeenCalled();
    expect(fx.router.captured).toHaveLength(0);
  });

  it("external empty ListCosmosAccounts opens the register page once and rejects before unlock/permission", async () => {
    const fx = fixture("empty");
    await expect(
      fx.router.send(new ListCosmosAccountsMsg("cosmos-1"), false)
    ).rejects.toThrow("Users need to create their accounts first");
    expect(fx.tabsCreate).toHaveBeenCalledTimes(1);
    expect(fx.tabsCreate).toHaveBeenCalledWith({ url: REGISTER_URL });
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.router.captured).toHaveLength(0);
  });

  it("external empty registration stays throttled within 30s and every request is rejected", async () => {
    const fx = fixture("empty");
    await expect(
      fx.router.send(new ListCosmosAccountsMsg("cosmos-1"), false)
    ).rejects.toThrow("Users need to create their accounts first");
    await expect(
      fx.router.send(new ListCosmosAccountsMsg("cosmos-1"), false)
    ).rejects.toThrow("Users need to create their accounts first");
    expect(fx.tabsCreate).toHaveBeenCalledTimes(1);
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.router.captured).toHaveLength(0);
  });

  it("trusted internal empty global chain-info readiness is a no-op", async () => {
    const fx = fixture("empty");
    const captured: CapturedInteraction[] = [];
    await expect(
      fx.permissionInteractive.checkOrGrantGetChainInfosWithoutEndpointsPermission(
        directEnv(true, captured),
        DAPP_ORIGIN
      )
    ).resolves.toBeUndefined();
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.tabsCreate).not.toHaveBeenCalled();
    expect(captured).toHaveLength(0);
    expect(fx.permission.getGlobalPermissionOrigins("get-chain-infos")).toEqual(
      []
    );
  });

  it("trusted internal empty GetChainInfosWithoutEndpoints resolves registered chains with zero side effects", async () => {
    const fx = fixture("empty");
    const result = (await fx.router.send(
      new GetChainInfosWithoutEndpointsMsg(),
      true
    )) as { chainInfos: ChainInfo[] };
    expect(result.chainInfos.map((info) => info.chainId)).toEqual(
      expect.arrayContaining(["cosmos-1", "eip155:1", "eip155:137"])
    );
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.tabsCreate).not.toHaveBeenCalled();
    expect(fx.router.captured).toHaveLength(0);
  });

  it("external empty GetChainInfosWithoutEndpoints opens register and rejects before unlock", async () => {
    const fx = fixture("empty");
    await expect(
      fx.router.send(new GetChainInfosWithoutEndpointsMsg(), false)
    ).rejects.toThrow("Users need to create their accounts first");
    expect(fx.tabsCreate).toHaveBeenCalledTimes(1);
    expect(fx.tabsCreate).toHaveBeenCalledWith({ url: REGISTER_URL });
    expect(fx.keyring.unlock).not.toHaveBeenCalled();
    expect(fx.router.captured).toHaveLength(0);
  });

  it("internal basic access permission resolves without interaction or persistence", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    await expect(
      fx.permission.checkOrGrantBasicAccessPermission(
        directEnv(true, captured),
        ["cosmos-1"],
        DAPP_ORIGIN
      )
    ).resolves.toBeUndefined();
    expect(captured).toHaveLength(0);
    expect(
      fx.permission.getOriginPermittedChains(
        DAPP_ORIGIN,
        getBasicAccessPermissionType()
      )
    ).toEqual([]);
  });

  it("external non-empty basic access: unlock + interaction + approve persists the grant", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    const ready = fx.permissionInteractive.ensureEnabled(
      directEnv(false, captured),
      ["cosmos-1"],
      DAPP_ORIGIN
    );
    await awaitInteractions(captured, 1);
    const data = captured[0].data;
    expect(data.data.chainIds).toEqual(["cosmos-1"]);
    expect(data.data.type).toBe(getBasicAccessPermissionType());
    expect(data.data.origins).toEqual([DAPP_ORIGIN]);
    expect(data.data.options?.isForEVM).toBeUndefined();
    await fx.interaction.approveV2(data.id, undefined);
    await expect(ready).resolves.toBeUndefined();
    expect(fx.keyring.unlock).toHaveBeenCalledTimes(1);
    expect(fx.keyring.state.status).toBe("unlocked");
    // Permissions are stored under the base chain id (ChainIdHelper normalizes
    // "cosmos-1" to the family base id "cosmos").
    expect(
      fx.permission.getOriginPermittedChains(
        DAPP_ORIGIN,
        getBasicAccessPermissionType()
      )
    ).toEqual(["cosmos"]);
  });

  it("external non-empty basic access: user rejection rejects and persists nothing", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    const ready = fx.permissionInteractive.ensureEnabled(
      directEnv(false, captured),
      ["cosmos-1"],
      DAPP_ORIGIN
    );
    await awaitInteractions(captured, 1);
    await fx.interaction.rejectV2(captured[0].data.id);
    await expect(ready).rejects.toThrow("Request rejected");
    expect(
      fx.permission.getOriginPermittedChains(
        DAPP_ORIGIN,
        getBasicAccessPermissionType()
      )
    ).toEqual([]);
  });

  it("external non-empty global chain-info permission: approve persists; second call needs no new interaction", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    const ready =
      fx.permissionInteractive.checkOrGrantGetChainInfosWithoutEndpointsPermission(
        directEnv(false, captured),
        DAPP_ORIGIN
      );
    await awaitInteractions(captured, 1);
    const data = captured[0].data;
    await fx.interaction.approveV2(data.id, undefined);
    await expect(ready).resolves.toBeUndefined();
    expect(fx.permission.getGlobalPermissionOrigins("get-chain-infos")).toEqual(
      [DAPP_ORIGIN]
    );

    const again =
      fx.permissionInteractive.checkOrGrantGetChainInfosWithoutEndpointsPermission(
        directEnv(false, captured),
        DAPP_ORIGIN
      );
    await expect(again).resolves.toBeUndefined();
    expect(captured).toHaveLength(1);
  });

  it("EVM readiness preserves chain and options: approving the new chain id updates the EVM selection", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    const ready = fx.permissionInteractive.ensureEnabledForEVM(
      directEnv(false, captured),
      DAPP_ORIGIN,
      "eip155:137"
    );
    await awaitInteractions(captured, 1);
    const data = captured[0].data;
    expect(data.data.chainIds).toEqual(["eip155:137"]);
    expect(data.data.options?.isForEVM).toBe(true);
    await fx.interaction.approveV2(data.id, "eip155:137");
    await expect(ready).resolves.toBeUndefined();
    expect(fx.keyring.unlock).toHaveBeenCalledTimes(1);
    expect(fx.permission.getCurrentChainIdForEVM(DAPP_ORIGIN)).toBe(
      "eip155:137"
    );
    expect(
      fx.permission.getOriginPermittedChains(
        DAPP_ORIGIN,
        getBasicAccessPermissionType()
      )
    ).toEqual(["eip155:137"]);
  });

  it("EVM readiness user rejection surfaces EthereumProviderRpcError 4001", async () => {
    const fx = fixture("locked");
    const captured: CapturedInteraction[] = [];
    const ready = fx.permissionInteractive.ensureEnabledForEVM(
      directEnv(false, captured),
      DAPP_ORIGIN,
      "eip155:137"
    );
    await awaitInteractions(captured, 1);
    await fx.interaction.rejectV2(captured[0].data.id);
    await expect(ready).rejects.toThrow(EthereumProviderRpcError);
    await expect(ready).rejects.toMatchObject({
      code: 4001,
      message: "User Rejected Request",
    });
  });

  it("external internal-only vault lookup is rejected by the real guard before the handler", async () => {
    const fx = fixture("empty");
    const lookup = jest.spyOn(fx.cosmosService, "getKeysForVaultsSettled");
    await expect(
      fx.router.send(
        new GetCosmosKeysForEachVaultSettledMsg("cosmos-1", ["vault-1"]),
        false
      )
    ).rejects.toThrow("Permission rejected");
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
  });

  it("mismatched message origin is rejected by the real guard before the handler", async () => {
    const fx = fixture("empty");
    const list = jest.spyOn(fx.cosmosService, "getKeysForVaultsSettled");
    await expect(
      fx.router.send(
        new ListCosmosAccountsMsg("cosmos-1"),
        false,
        DAPP_URL,
        "https://evil.example"
      )
    ).rejects.toThrow("Invalid origin");
    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
  });

  it("direct handler defense: external direct invocation of the internal-only vault lookup throws", async () => {
    const fx = fixture("empty");
    const handler = getHandler(fx.cosmosService, fx.permissionInteractive);
    const captured: CapturedInteraction[] = [];
    await expect(
      handler(
        directEnv(false, captured),
        new GetCosmosKeysForEachVaultSettledMsg("cosmos-1", ["vault-1"])
      )
    ).rejects.toThrow("Internal vault lookup required");
    expect(captured).toHaveLength(0);
  });

  it("trusted internal empty-keyring vault lookup resolves the real [] contract", async () => {
    const fx = fixture("empty");
    const handler = getHandler(fx.cosmosService, fx.permissionInteractive);
    const captured: CapturedInteraction[] = [];
    await expect(
      handler(
        directEnv(true, captured),
        new GetCosmosKeysForEachVaultSettledMsg("cosmos-1", [])
      )
    ).resolves.toEqual([]);
    expect(captured).toHaveLength(0);
  });

  it("actual generic internal-empty permission delegates grant/check without interaction or stored grant", async () => {
    const fx = fixture("empty");
    const captured: CapturedInteraction[] = [];
    const env = directEnv(true, captured);
    const type = "secret20-viewing-key";
    const options = { permissionTypeForMessage: type };
    const grant = jest.spyOn(fx.permission, "grantPermission");
    const check = jest.spyOn(fx.permission, "checkPermission");
    const add = jest.spyOn(fx.permission, "addPermission");
    try {
      await expect(
        fx.permission.checkOrGrantPermission(
          env,
          ["cosmos-1"],
          type,
          DAPP_ORIGIN,
          options
        )
      ).resolves.toBeUndefined();
      expect(grant).toHaveBeenCalledTimes(1);
      expect(grant).toHaveBeenCalledWith(
        env,
        ["cosmos-1"],
        type,
        [DAPP_ORIGIN],
        options
      );
      expect(check).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledWith(env, "cosmos-1", type, DAPP_ORIGIN);
      expect(add).not.toHaveBeenCalled();
      expect(fx.permission.hasPermission("cosmos-1", type, DAPP_ORIGIN)).toBe(
        false
      );
      expect(fx.permission.getAllPermissionDataPerOrigin()).toEqual({});
      expect(captured).toHaveLength(0);
      expect(fx.keyring.state.status).toBe("empty");
      expect(fx.keyring.unlock).not.toHaveBeenCalled();
      expect(fx.tabsCreate).not.toHaveBeenCalled();
    } finally {
      grant.mockRestore();
      check.mockRestore();
      add.mockRestore();
    }
  });

  it("actual generic external viewing-key approval stores exact grant and repeat avoids interaction", async () => {
    const fx = fixture("unlocked");
    const captured: CapturedInteraction[] = [];
    const env = directEnv(false, captured);
    const type = "secret20-viewing-key";
    const options = { permissionTypeForMessage: type };
    const add = jest.spyOn(fx.permission, "addPermission");
    try {
      const ready = fx.permission.checkOrGrantPermission(
        env,
        ["cosmos-1"],
        type,
        DAPP_ORIGIN,
        options
      );
      await awaitInteractions(captured, 1);
      // External interactions open the shell at ""; their stored request owns
      // the requested route used by the actual UI.
      expect(captured[0].uri).toBe("");
      expect(captured[0].data.uri).toBe("/access/viewing-key");
      expect(captured[0].data.data).toEqual({
        chainIds: ["cosmos-1"],
        type,
        origins: [DAPP_ORIGIN],
        options,
      });
      expect(add).not.toHaveBeenCalled();
      await fx.interaction.approveV2(captured[0].data.id, undefined);
      await expect(ready).resolves.toBeUndefined();
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith(["cosmos-1"], type, [DAPP_ORIGIN]);
      expect(fx.permission.getOriginPermittedChains(DAPP_ORIGIN, type)).toEqual(
        ["cosmos"]
      );
      expect(fx.permission.hasPermission("cosmos-1", type, DAPP_ORIGIN)).toBe(
        true
      );
      expect(fx.permission.hasPermission("eip155:1", type, DAPP_ORIGIN)).toBe(
        false
      );
      expect(
        fx.permission.hasPermission("cosmos-1", type, "https://other.example")
      ).toBe(false);
      expect(
        fx.permission.hasPermission(
          "cosmos-1",
          getBasicAccessPermissionType(),
          DAPP_ORIGIN
        )
      ).toBe(false);
      await expect(
        fx.permission.checkOrGrantPermission(
          env,
          ["cosmos-1"],
          type,
          DAPP_ORIGIN,
          options
        )
      ).resolves.toBeUndefined();
      expect(captured).toHaveLength(1);
      expect(add).toHaveBeenCalledTimes(1);
      expect(fx.keyring.unlock).not.toHaveBeenCalled();
      expect(fx.tabsCreate).not.toHaveBeenCalled();
    } finally {
      add.mockRestore();
    }
  });

  it("actual generic external viewing-key rejection stores no grant", async () => {
    const fx = fixture("unlocked");
    const captured: CapturedInteraction[] = [];
    const type = "secret20-viewing-key";
    const options = { permissionTypeForMessage: type };
    const add = jest.spyOn(fx.permission, "addPermission");
    try {
      const ready = fx.permission.checkOrGrantPermission(
        directEnv(false, captured),
        ["cosmos-1"],
        type,
        DAPP_ORIGIN,
        options
      );
      // Attach the rejection assertion before driving the real interaction.
      const rejection = expect(ready).rejects.toThrow("Request rejected");
      await awaitInteractions(captured, 1);
      expect(captured[0].uri).toBe("");
      expect(captured[0].data.uri).toBe("/access/viewing-key");
      expect(captured[0].data.data).toEqual({
        chainIds: ["cosmos-1"],
        type,
        origins: [DAPP_ORIGIN],
        options,
      });
      await fx.interaction.rejectV2(captured[0].data.id);
      await rejection;
      expect(add).not.toHaveBeenCalled();
      expect(fx.permission.hasPermission("cosmos-1", type, DAPP_ORIGIN)).toBe(
        false
      );
      expect(fx.permission.getAllPermissionDataPerOrigin()).toEqual({});
      expect(captured).toHaveLength(1);
      expect(fx.keyring.unlock).not.toHaveBeenCalled();
      expect(fx.tabsCreate).not.toHaveBeenCalled();
    } finally {
      add.mockRestore();
    }
  });
});
