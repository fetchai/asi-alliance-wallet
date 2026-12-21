import { webcrypto } from "crypto";
import type Transport from "@ledgerhq/hw-transport";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { BACKGROUND_PORT, Env, Message, Router } from "@keplr-wallet/router";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import { ChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { InteractionService } from "../interaction";
import { LedgerService } from "../ledger";
import { init as initLedger } from "../ledger/init";
import { LedgerApp, TryLedgerInitMsg } from "../ledger";
import { KeyRingLedgerService } from "../keyring-ledger/service";
import { VaultService } from "../vault/service";
import { init } from "./init";
import {
  InitializeEthereumLedgerKeyMsg,
  LockKeyRingMsg,
  SelectKeyRingMsg,
  UnlockKeyRingMsg,
} from "./messages";
import { KEYRING_COMMITTED_ERROR_MODULE } from "./types";
import { KeyRingService } from "./service";
import { ACTIVE_KEY } from "../vault/persistence";

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});

const password = "public-ledger-fixture";
const path = { account: 7, change: 1, addressIndex: 11 };
const cosmosKey = Buffer.from(
  "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  "hex"
);
const ethereumKey = Buffer.from(
  "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
  "hex"
);
const defaultPath = [0x8000002c, 0x8000003c, 0x80000000, 0, 0];
const persistedPath = [0x8000002c, 0x8000003c, 0x80000007, 1, 11];
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};

const chain = (chainId: string, features: string[] = []): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  rpc: "https://rpc.invalid",
  rest: "https://rest.invalid",
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  currencies: [currency],
  feeCurrencies: [currency],
  stakeCurrency: currency,
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

class LedgerRouter extends Router {
  constructor() {
    super(
      (sender): Env => ({
        sender,
        isInternalMsg: sender.id === "wallet",
        requestInteraction: async () => {
          throw new Error("Unexpected interaction");
        },
      })
    );
    this.addGuard(ExtensionGuards.checkOriginIsValid);
    this.addGuard(ExtensionGuards.checkMessageIsInternal);
  }

  protected attachHandler(): void {}
  protected detachHandler(): void {}

  send<T>(msg: Message<T>, internal = true) {
    return this.handleMessage(
      {
        type: msg.type(),
        msg: {
          ...JSON.parse(JSON.stringify(msg)),
          origin: "https://wallet.invalid",
        },
      },
      { url: "https://wallet.invalid/page", id: internal ? "wallet" : "page" }
    );
  }
}

async function fixture(
  mode: "success" | "pause" | "cancel" | "invalid" = "success",
  evm = false
) {
  const entered = deferred();
  const resume = deferred();
  const paths: number[][] = [];
  const send = jest.fn(
    async (cla: number, ins: number, p1: number, p2: number, data: Buffer) => {
      expect([cla, ins, p1, p2]).toEqual([0xe0, 0x02, 0, 0]);
      const fields = Array.from({ length: data[0] }, (_, n) =>
        data.readUInt32BE(1 + 4 * n)
      );
      paths.push(fields);
      const probe = fields[2] === defaultPath[2];
      if (!probe) {
        entered.resolve();
        if (mode === "pause") await resume.promise;
        if (mode === "cancel") throw new Error("Ledger request cancelled");
      }
      const pubKey = probe
        ? cosmosKey
        : mode === "invalid"
        ? Buffer.alloc(33)
        : ethereumKey;
      return Buffer.concat([
        Buffer.from([pubKey.length]),
        pubKey,
        Buffer.from([0, 0x90, 0]),
      ]);
    }
  );
  const ledger = new LedgerService(new MemoryKVStore("ledger"), {
    defaultMode: "synthetic",
    transportIniters: {
      synthetic: async () =>
        ({
          send,
          decorateAppAPIMethods: jest.fn(),
          close: async () => undefined,
        } as unknown as Transport),
    },
  });

  const requester = { sendMessage: jest.fn().mockResolvedValue(undefined) };
  const interaction = new InteractionService(requester, {
    getIsEnabled: () => false,
  } as never);
  await ledger.init(interaction);
  const vaultKV = new MemoryKVStore("vault");
  const vault = new VaultService(vaultKV);
  await vault.init();
  const analytics = {
    logEventIgnoreError: jest.fn(),
    logEvent: jest.fn(),
  } as never;
  const chains = new ChainsService(
    new MemoryKVStore("chains"),
    {
      kvStore: new MemoryKVStore("migration"),
      updaterKVStore: new MemoryKVStore("updater"),
    },
    [
      chain("cosmos-1"),
      evm
        ? {
            ...chain("evm-1"),
            evm: { chainId: 9001, rpc: "https://evm.invalid" },
          }
        : chain("evm-1", ["eth-address-gen", "eth-key-sign"]),
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    analytics,
    interaction,
    undefined
  );
  await chains.init();
  const ui = new ChainsUIService(new MemoryKVStore("chain-ui"), chains, vault);
  const service = new KeyRingService(
    new MemoryKVStore("keyring"),
    {
      kvStore: new MemoryKVStore("legacy"),
      commonCrypto: {} as never,
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => [],
    },
    requester,
    chains,
    ui,
    interaction,
    vault,
    analytics,
    {} as never,
    [new KeyRingLedgerService()]
  );
  const router = new LedgerRouter();
  init(router, service, ledger);
  initLedger(router, ledger);
  await router.listen(BACKGROUND_PORT);

  const other = await service.createLedgerKeyRing(
    cosmosKey,
    "Cosmos",
    path,
    "Other",
    password
  );
  const owner = await service.createLedgerKeyRing(
    cosmosKey,
    "Cosmos",
    path,
    "Owner"
  );
  await router.send(new SelectKeyRingMsg(owner));
  const selection = await chains.selectChainWithAck("evm-1");
  const message = new InitializeEthereumLedgerKeyMsg(owner, selection);
  const material = (id = owner) =>
    vault.getVault("keyRing", id)?.insensitive["Ethereum"];
  return {
    router,
    owner,
    other,
    selection,
    chains,
    service,
    vault,
    vaultKV,
    material,
    paths,
    message,
    entered,
    resume,
  };
}

test("Ethermint guidance, persisted nondefault APDU path, immediate read and durable reload", async () => {
  const f = await fixture();
  await expect(
    Promise.resolve().then(() => f.service.getPubKey("evm-1", f.owner))
  ).rejects.toMatchObject({
    module: "keyring",
    code: 901,
    message: expect.stringContaining("Initialize Ethereum app"),
  });
  await f.router.send(f.message);
  expect(f.paths).toEqual([defaultPath, persistedPath]);
  expect(
    Buffer.from(
      (await f.service.getPubKey("evm-1", f.owner)).toBytes()
    ).toString("hex")
  ).toBe(ethereumKey.toString("hex"));
  expect(
    Buffer.from(
      (await f.service.getPubKey("cosmos-1", f.owner)).toBytes()
    ).toString("hex")
  ).toBe(cosmosKey.toString("hex"));
  const restarted = new VaultService(f.vaultKV);
  await restarted.init();
  expect(
    restarted.getVault("keyRing", f.owner)?.insensitive["Ethereum"]
  ).toEqual({
    pubKey: ethereumKey.toString("hex"),
  });

  await expect(f.router.send(f.message)).rejects.toThrow("already appended");
  expect(f.paths).toHaveLength(2);
  expect(f.material()).toEqual({ pubKey: ethereumKey.toString("hex") });
});

test("rejects raw page origin, wrong owner, stale revision and ineligible chain before Ledger I/O", async () => {
  const f = await fixture();
  await expect(f.router.send(f.message, false)).rejects.toThrow(
    "Permission rejected"
  );
  await expect(
    f.router.send(new InitializeEthereumLedgerKeyMsg(f.other, f.selection))
  ).rejects.toThrow("revoked");
  await expect(
    f.router.send(
      new InitializeEthereumLedgerKeyMsg(f.owner, {
        ...f.selection,
        revision: f.selection.revision - 1,
      })
    )
  ).rejects.toThrow("revoked");
  const cosmos = await f.chains.selectChainWithAck("cosmos-1");
  await expect(
    f.router.send(new InitializeEthereumLedgerKeyMsg(f.owner, cosmos))
  ).rejects.toThrow("does not support");
  expect(f.paths).toEqual([]);
});

test.each(["owner", "session", "network"] as const)(
  "late hardware response is denied across %s replacement, including a return to the original selection",
  async (replacement) => {
    const f = await fixture("pause");
    const request = f.router.send(f.message);
    const denied = expect(request).rejects.toThrow(/revoked/i);
    await f.entered.promise;
    switch (replacement) {
      case "owner":
        await f.router.send(new SelectKeyRingMsg(f.other));
        await f.router.send(new SelectKeyRingMsg(f.owner));
        break;
      case "session":
        await f.router.send(new LockKeyRingMsg());
        await f.router.send(new UnlockKeyRingMsg(password));
        break;
      case "network":
        await f.chains.selectChainWithAck("cosmos-1");
        await f.chains.selectChainWithAck("evm-1");
        break;
    }
    f.resume.resolve();
    await denied;
    expect(f.material()).toBeUndefined();
    expect(f.material(f.other)).toBeUndefined();
  }
);

test.each(["cancel", "invalid"] as const)(
  "%s transport data cannot append Ethereum material",
  async (mode) => {
    const f = await fixture(mode);
    await expect(f.router.send(f.message)).rejects.toThrow();
    expect(f.paths).toEqual([defaultPath, persistedPath]);
    expect(f.material()).toBeUndefined();
  }
);

test("native Ethereum metadata is eligible; generic init still uses its existing default path", async () => {
  const f = await fixture("success", true);
  await f.router.send(new TryLedgerInitMsg(LedgerApp.Ethereum, "Cosmos"));
  expect(f.paths).toEqual([defaultPath, defaultPath]);
  expect(f.material()).toBeUndefined();
  await f.router.send(f.message);
  expect(f.paths.slice(2)).toEqual([defaultPath, persistedPath]);
  expect(f.material()).toEqual({ pubKey: ethereumKey.toString("hex") });
});

test("lock after the durable pointer write retains the committed route outcome", async () => {
  const f = await fixture();
  const set = f.vaultKV.set.bind(f.vaultKV);
  let lock: Promise<void> | undefined;
  jest.spyOn(f.vaultKV, "set").mockImplementation(async (key, value) => {
    await set(key, value);
    if (key === ACTIVE_KEY && !lock) lock = f.vault.lock();
  });
  await expect(f.router.send(f.message)).rejects.toMatchObject({
    module: KEYRING_COMMITTED_ERROR_MODULE,
  });
  await lock;
  expect(f.material()).toEqual({ pubKey: ethereumKey.toString("hex") });
});
