import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { Env, Message, Router } from "@keplr-wallet/router";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import type { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { webcrypto } from "crypto";
import { InteractionService } from "../interaction";
import { init as initInteraction } from "../interaction/init";
import { ApproveInteractionV2Msg } from "../interaction/messages";
import { PushInteractionDataMsg } from "../interaction/foreground";
import { PermissionService, getBasicAccessPermissionType } from "../permission";
import { KeyRingEthereumService } from "../keyring-ethereum/service";
import { NetworkAuthority } from "./authority";
import { init } from "./init";
import {
  ClearSignSwitchTicketMsg,
  GetNetworkProjectionMsg,
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  SignSwitchOwnerStamp,
  GetSignSwitchTicketValidMsg,
  IssueSignSwitchTicketMsg,
  SelectSelectedChainMsg,
  SetSelectedChainMsg,
  SetChainEndpointsMsg,
  SwitchNetworkByChainIdMsg,
  SuggestChainInfoMsg,
} from "./messages";
import { addNetworkSurfacesSyncListener } from "./network-surfaces-sync-fanout";
import { ChainsService } from "./service";
import { initializeChainsForRouting } from "../index";

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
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
class WireRouter extends Router {
  constructor(
    service: ChainsService,
    permission: PermissionService,
    opens: {
      record: (id: string) => void;
    },
    readOwner?: () => SignSwitchOwnerStamp,
    interaction?: InteractionService
  ) {
    super((sender) => ({
      sender,
      isInternalMsg: sender.id === "public-wallet-fixture",
      requestInteraction: (_uri, msg) => {
        opens.record((msg as unknown as PushInteractionDataMsg).data.id);
        return new Promise<never>(() => {
          /* The browser interaction stays open until approval. */
        });
      },
    }));
    this.addGuard(ExtensionGuards.checkOriginIsValid);
    this.addGuard(ExtensionGuards.checkMessageIsInternal);
    init(
      this,
      service,
      permission,
      { ensureKeyRingNotEmpty: async () => undefined } as never,
      readOwner
    );
    if (interaction) initInteraction(this, interaction);
  }
  protected attachHandler(): void {}
  protected detachHandler(): void {}
  send<R>(
    msg: Message<R>,
    internal = true,
    origin = "https://dapp.example"
  ): Promise<R> {
    return this.handleMessage(
      { type: msg.type(), msg: { ...JSON.parse(JSON.stringify(msg)), origin } },
      {
        id: internal ? "public-wallet-fixture" : "external-page",
        url: "https://dapp.example/page",
      }
    ) as Promise<R>;
  }
}
const fixture = (
  extra: ChainInfo[] = [],
  readOwner?: () => SignSwitchOwnerStamp,
  modular: ModularChainInfo[] = [],
  kv = new MemoryKVStore("R1-A-selection")
) => {
  const opened = deferred<string>();
  const openedSecond = deferred<string>();
  let openCount = 0;
  const opens = {
    record: (id: string) => {
      openCount++;
      if (openCount === 1) {
        opened.resolve(id);
      } else if (openCount === 2) {
        openedSecond.resolve(id);
      }
    },
  };
  const requester = { sendMessage: jest.fn().mockResolvedValue(undefined) };
  const interaction = new InteractionService(requester, {
    getIsEnabled: () => false,
  } as never);
  const service = new ChainsService(
    kv,
    {
      kvStore: new MemoryKVStore("public-migration"),
      updaterKVStore: new MemoryKVStore("public-updater"),
    },
    [
      chain("cosmos-1"),
      chain("cardano-preview", ["cardano"]),
      chain("cardano-preprod", ["cardano"]),
      chain("eip155:1", [], 1),
      chain("evm-cosmos-1", ["eth-address-gen"], 9001),
      ...extra,
      ...modular,
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    { logEventIgnoreError: () => undefined } as never,
    interaction,
    undefined
  );
  const permission = new PermissionService(
    new MemoryKVStore("public-permission"),
    [],
    interaction,
    service
  );
  return {
    kv,
    service,
    permission,
    interaction,
    requester,
    opened,
    openedSecond,
    router: new WireRouter(service, permission, opens, readOwner, interaction),
  };
};
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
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
});

describe("authority startup composition", () => {
  it.each(["marker read", "updater read", "component write", "marker write"])(
    "initial authority fault then migration %s stays fatal and retries the full registry",
    async (fault) => {
      const kv = new MemoryKVStore("I-registry");
      const legacy = new MemoryKVStore("I-legacy");
      const updater = new MemoryKVStore("I-updater");
      await legacy.set("chain-infos", [chain("legacy-1")]);
      await updater.set("chain-info-endpoints/legacy", {
        rpc: "https://legacy-endpoint.example",
      });
      await updater.set("legacy", { features: ["legacy-feature"] });
      const service = new ChainsService(
        kv,
        {
          kvStore: legacy,
          updaterKVStore: updater,
          readLegacyLastViewChainId: async () => "legacy-1",
        },
        [chain("cosmos-1")],
        [],
        {
          organizationName: "unused",
          repoName: "unused",
          branchName: "unused",
        },
        { logEventIgnoreError: () => undefined } as never,
        { dispatchEvent: () => undefined } as never,
        undefined
      );
      const router = new WireRouter(service, {} as never, {
        record: () => undefined,
      });
      const get = kv.get.bind(kv);
      const set = kv.set.bind(kv);
      const updaterGet = updater.get.bind(updater);
      let firstAuthorityRead = true;
      let failMigration = true;
      jest.spyOn(kv, "get").mockImplementation(async (key) => {
        if (key === NetworkAuthority.SNAPSHOT_KV_KEY && firstAuthorityRead) {
          firstAuthorityRead = false;
          throw new Error("transient authority read");
        }
        if (failMigration && fault === "marker read" && key === "migration/v1")
          throw new Error("unrelated migration read");
        return get(key);
      });
      jest.spyOn(updater, "get").mockImplementation(async (key) => {
        if (failMigration && fault === "updater read" && key === "legacy")
          throw new Error("unrelated migration read");
        return updaterGet(key);
      });
      jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
        if (
          failMigration &&
          ((fault === "component write" && key === "endpoints/endpoints") ||
            (fault === "marker write" && key === "migration/v1"))
        )
          throw new Error("unrelated migration write");
        return set(key, value);
      });
      const start = () =>
        router.listen("background", async () => {
          await initializeChainsForRouting(service, "init");
          await initializeChainsForRouting(service, "afterInit");
        });
      try {
        await expect(start()).rejects.toThrow("unrelated migration");
        expect(router.isInitialized).toBe(false);
        expect(await get(NetworkAuthority.SNAPSHOT_KV_KEY)).toBeUndefined();
        await expect(service.getNetworkProjection()).rejects.toThrow(
          "unrelated migration"
        );
        expect(await get(NetworkAuthority.SNAPSHOT_KV_KEY)).toBeUndefined();
        failMigration = false;
        await start();
        const projection = await router.send(new GetNetworkProjectionMsg());
        expect(projection.selection.chainId).toBe("legacy-1");
        expect(projection.chainInfos.map((entry) => entry.chainId)).toEqual([
          "cosmos-1",
          "legacy-1",
        ]);
        expect(
          projection.chainInfos.find((entry) => entry.chainId === "legacy-1")
        ).toMatchObject({
          rpc: "https://legacy-endpoint.example",
          features: ["legacy-feature"],
        });
        expect(await get(NetworkAuthority.SNAPSHOT_KV_KEY)).toMatchObject({
          chainId: "legacy-1",
          projection: {
            suggested: [{ chainId: "legacy-1" }],
            endpoints: [{ chainId: "legacy-1" }],
          },
        });
      } finally {
        router.unlisten();
        jest.restoreAllMocks();
      }
    }
  );

  it("keeps unrelated init storage errors fatal", async () => {
    const f = fixture();
    const get = f.kv.get.bind(f.kv);
    jest.spyOn(f.kv, "get").mockImplementation(async (key) => {
      if (key === "migration/v1")
        throw new Error("unrelated migration failure");
      return get(key);
    });
    await expect(initializeChainsForRouting(f.service, "init")).rejects.toThrow(
      "unrelated migration failure"
    );
  });

  it("keeps unrelated afterInit storage errors fatal after authority hydration", async () => {
    const f = fixture();
    await f.service.init();
    const get = f.kv.get.bind(f.kv);
    jest.spyOn(f.kv, "get").mockImplementation(async (key) => {
      if (key === "last_embed_chain_infos")
        throw new Error("unrelated afterInit failure");
      return get(key);
    });
    await expect(
      initializeChainsForRouting(f.service, "afterInit")
    ).rejects.toThrow("unrelated afterInit failure");
  });

  it("does not blanket-swallow a durable write failure after hydration", async () => {
    const f = fixture();
    await f.service.init();
    const set = f.kv.set.bind(f.kv);
    jest.spyOn(f.kv, "set").mockImplementation(async (key, value) => {
      if (key === "last_embed_chain_infos")
        throw new Error("unrelated afterInit write");
      return set(key, value);
    });
    await expect(
      initializeChainsForRouting(f.service, "afterInit")
    ).rejects.toThrow("unrelated afterInit write");
  });
});

describe("actual router and approved switch authority", () => {
  it("retains registered internal legacy void transport and denies external legacy without writes", async () => {
    const { router, kv } = fixture();
    const writes = jest.spyOn(kv, "set");
    await expect(
      router.send(new SetSelectedChainMsg("cardano-preview"), false)
    ).rejects.toThrow("Permission rejected");
    expect(writes).not.toHaveBeenCalled();
    await router.send(new GetNetworkProjectionMsg());
    await expect(
      router.send(new SetSelectedChainMsg("cardano-preview"))
    ).resolves.toBeUndefined();
    expect(
      (await router.send(new GetNetworkProjectionMsg())).selection
    ).toEqual({ chainId: "cardano-preview", revision: 2 });
  });
  it("internal selection ACK is denied externally and returned only after durability", async () => {
    const { router, kv } = fixture();
    await expect(
      router.send(new SelectSelectedChainMsg("cardano-preview"), false)
    ).rejects.toThrow("Permission rejected");
    await router.send(new GetNetworkProjectionMsg());
    const entered = deferred(),
      release = deferred(),
      save = kv.set.bind(kv);
    jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
      if (key === NetworkAuthority.SNAPSHOT_KV_KEY) {
        entered.resolve();
        await release.promise;
      }
      return save(key, value);
    });
    let done = false;
    const pending = router
      .send(new SetSelectedChainMsg("cardano-preview"))
      .then((ack) => {
        done = true;
        return ack;
      });
    await entered.promise;
    expect(done).toBe(false);
    release.resolve();
    await expect(pending).resolves.toBeUndefined();
  });
  it.each([false, true])(
    "provider and strict approval await durable save (reject=%s)",
    async (fail) => {
      const { router, kv, opened, permission } = fixture();
      const before = (await router.send(new GetNetworkProjectionMsg()))
        .selection;
      const entered = deferred(),
        release = deferred(),
        save = kv.set.bind(kv);
      jest.spyOn(kv, "set").mockImplementation(async (key, value) => {
        if (key === NetworkAuthority.SNAPSHOT_KV_KEY) {
          entered.resolve();
          await release.promise;
          if (fail) {
            throw new Error("durable failure");
          }
        }
        return save(key, value);
      });
      const fanout: unknown[] = [],
        off = addNetworkSurfacesSyncListener((event) => {
          fanout.push(event);
        });
      const grants = jest.spyOn(permission, "addPermission");
      let done = false;
      const pending = router
        .send(new SwitchNetworkByChainIdMsg("cardano-preview"), false)
        .then(() => {
          done = true;
        });
      const result = pending.then(
        () => undefined,
        (e: Error) => e.message
      );
      try {
        const id = await opened.promise;
        let approvalFinished = false;
        const approval = router
          .send(new ApproveInteractionV2Msg(id, "cardano-preview", true))
          .then(
            () => undefined,
            (error: Error) => error.message
          )
          .finally(() => {
            approvalFinished = true;
          });
        await entered.promise;
        expect(done).toBe(false);
        expect(approvalFinished).toBe(false);
        expect(grants).not.toHaveBeenCalled();
        expect(fanout).toEqual([]);
        expect(await kv.get(NetworkAuthority.SNAPSHOT_KV_KEY)).toMatchObject(
          before
        );
        expect(
          permission.getCurrentChainIdForEVM("https://dapp.example")
        ).toBeUndefined();
        release.resolve();
        expect(await result).toBe(fail ? "durable failure" : undefined);
        expect(await approval).toBe(fail ? "durable failure" : undefined);
        expect(grants).toHaveBeenCalledTimes(fail ? 0 : 1);
        const after = (await router.send(new GetNetworkProjectionMsg()))
          .selection;
        expect(after).toEqual(
          fail
            ? before
            : { chainId: "cardano-preview", revision: before.revision + 1 }
        );
        expect(fanout).toHaveLength(fail ? 0 : 1);
        expect(done).toBe(!fail);
      } finally {
        release.resolve();
        off();
      }
    }
  );
  it.each([
    undefined,
    "",
    "cosmos-1",
    "cardano-preview-1",
    { chainId: "cardano-preview" },
  ])("rejects mismatched approval %p", async (approved) => {
    const { router, interaction, opened, permission, kv } = fixture();
    const before = await router.send(new GetNetworkProjectionMsg());
    const writes = jest.spyOn(kv, "set"),
      grants = jest.spyOn(permission, "addPermission");
    const pending = router.send(
      new SwitchNetworkByChainIdMsg("cardano-preview"),
      false
    );
    const rejected = expect(pending).rejects.toThrow(
      "does not match requested"
    );
    interaction.approve(await opened.promise, approved);
    await rejected;
    expect(writes).not.toHaveBeenCalled();
    expect(grants).not.toHaveBeenCalled();
    expect(await router.send(new GetNetworkProjectionMsg())).toEqual(before);
  });
  it("user rejection retains selection and permissions", async () => {
    const { router, interaction, opened, permission } = fixture();
    const before = await router.send(new GetNetworkProjectionMsg());
    const grants = jest.spyOn(permission, "addPermission");
    const pending = router.send(
      new SwitchNetworkByChainIdMsg("cardano-preview"),
      false
    );
    const rejected = expect(pending).rejects.toThrow("Request rejected");
    interaction.reject(await opened.promise);
    await rejected;
    expect(await router.send(new GetNetworkProjectionMsg())).toEqual(before);
    expect(grants).not.toHaveBeenCalled();
  });
  it.each(["missing", "cosmos-2", "cardano-preview-1"])(
    "exact registered target required before approval: %s",
    async (target) => {
      const { router, interaction } = fixture();
      await expect(
        router.send(new SwitchNetworkByChainIdMsg(target), false)
      ).rejects.toThrow("no registered chain");
      expect(interaction.getInteractionWaitingDataArray()).toEqual([]);
    }
  );
  it("revalidates registration after approval and rejects forged origins before interaction", async () => {
    const { router, service, permission, opened } = fixture();
    const grants = jest.spyOn(permission, "addPermission");
    await service.addSuggestedChainInfo(chain("custom-1"), undefined, true);
    await router.send(new GetNetworkProjectionMsg());
    await expect(
      router.send(
        new SwitchNetworkByChainIdMsg("cardano-preview"),
        false,
        "https://forged.example"
      )
    ).rejects.toThrow("Invalid origin");
    const pending = router.send(
      new SwitchNetworkByChainIdMsg("custom-1"),
      false
    );
    const rejected = expect(pending).rejects.toThrow("no registered chain");
    const id = await opened.promise;
    await service.removeSuggestedChainInfo("custom-1");
    await expect(
      router.send(new ApproveInteractionV2Msg(id, "custom-1", true))
    ).rejects.toThrow("no registered chain");
    await rejected;
    expect(grants).not.toHaveBeenCalled();
    expect(await service.getSelectedChain()).toBe("cosmos-1");
  });
  it("rejects strict requested switch after another surface selects, without granting permission", async () => {
    const { router, opened, permission } = fixture();
    const grants = jest.spyOn(permission, "addPermission");
    const pending = router.send(
      new SwitchNetworkByChainIdMsg("cardano-preview"),
      false
    );
    const rejected = expect(pending).rejects.toThrow("superseded");
    const id = await opened.promise;
    const latest = await router.send(
      new SelectSelectedChainMsg("cardano-preprod")
    );
    await expect(
      router.send(new ApproveInteractionV2Msg(id, "cardano-preview", true))
    ).rejects.toThrow("superseded");
    await rejected;
    expect(
      (await router.send(new GetNetworkProjectionMsg())).selection
    ).toEqual(latest);
    expect(grants).not.toHaveBeenCalled();
  });

  it("conditionally selects after endpoint commit without overriding a newer selection", async () => {
    const { router, service } = fixture();
    const before = (await router.send(new GetNetworkProjectionMsg())).selection;
    const rpc = "https://updated.invalid.example";
    await router.send(
      new SetChainEndpointsMsg("cosmos-1", rpc, undefined, undefined)
    );
    const latest = await router.send(
      new SelectSelectedChainMsg("cardano-preprod")
    );
    await expect(
      router.send(new SelectSelectedChainMsg("cosmos-1", before))
    ).rejects.toThrow("superseded");
    expect(service.getChainInfoOrThrow("cosmos-1").rpc).toBe(rpc);
    expect(
      (await router.send(new GetNetworkProjectionMsg())).selection
    ).toEqual(latest);
    await expect(
      router.send(
        new SelectSelectedChainMsg("cosmos-1", { ...latest, revision: 0 })
      )
    ).rejects.toThrow("Invalid expected");
    await expect(
      router.send(new SelectSelectedChainMsg("cosmos-1", latest))
    ).resolves.toEqual({
      chainId: "cosmos-1",
      revision: latest.revision + 1,
    });
  });

  it("EIP1193 actual PermissionService owns per-origin switch independently of generic Fetch selection", async () => {
    const { service, permission, interaction } = fixture();
    const ethereum = new KeyRingEthereumService(
      service,
      {} as never,
      {} as never,
      interaction,
      {} as never,
      permission,
      {} as never,
      {} as never,
      {} as never
    );
    const origin = "https://one.example",
      other = "https://two.example";
    permission.addPermission(
      ["eip155:1", "evm-cosmos-1"],
      getBasicAccessPermissionType(),
      [origin, other]
    );
    permission.setCurrentChainIdForEVM([origin, other], "eip155:1");
    await service.setSelectedChain("cardano-preview");
    const before = (await service.getNetworkProjection()).selection;
    await expect(
      ethereum.request(
        { isInternalMsg: false } as Env,
        origin,
        "wallet_switchEthereumChain",
        [{ chainId: "0x2329" }]
      )
    ).resolves.toBeNull();
    expect(permission.getCurrentChainIdForEVM(origin)).toBe("evm-cosmos-1");
    expect(permission.getCurrentChainIdForEVM(other)).toBe("eip155:1");
    expect((await service.getNetworkProjection()).selection).toEqual(before);
    await service.setSelectedChain("cardano-preprod");
    expect(permission.getCurrentChainIdForEVM(origin)).toBe("evm-cosmos-1");
    await expect(
      ethereum.request({ isInternalMsg: false } as Env, origin, "eth_chainId")
    ).resolves.toBe("0x2329");
  });
});

describe("real service sign-page context transport", () => {
  it("internal issue/valid/clear binds interaction, exact Cardano metadata and revision including ABA", async () => {
    const { router } = fixture();
    await router.send(new SelectSelectedChainMsg("cardano-preview"));
    await expect(
      router.send(new IssueSignSwitchTicketMsg("ix-1", "cardano-preview"))
    ).resolves.toEqual({ ok: true });
    await expect(
      router.send(new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview"))
    ).resolves.toEqual({ valid: true });
    for (const [id, chainId] of [
      ["ix-2", "cardano-preview"],
      ["ix-1", "cardano-preprod"],
      ["ix-1", "cardano-preview-1"],
    ]) {
      await expect(
        router.send(new GetSignSwitchTicketValidMsg(id, chainId))
      ).resolves.toEqual({ valid: false });
    }
    await router.send(new ClearSignSwitchTicketMsg("ix-other"));
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview")
      )
    ).toEqual({ valid: true });
    await router.send(new ClearSignSwitchTicketMsg("ix-1"));
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview")
      )
    ).toEqual({ valid: false });
    await router.send(new IssueSignSwitchTicketMsg("ix-2", "cardano-preview"));
    await router.send(new SelectSelectedChainMsg("cosmos-1"));
    await router.send(new SelectSelectedChainMsg("cardano-preview"));
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-2", "cardano-preview")
      )
    ).toEqual({ valid: false });
    await router.send(new IssueSignSwitchTicketMsg("ix-3", "cardano-preview"));
    await router.send(new ClearSignSwitchTicketMsg());
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-3", "cardano-preview")
      )
    ).toEqual({ valid: false });
  });
  it("ticket messages deny external callers without hydration/write/clear; validation fails closed", async () => {
    const { router, kv } = fixture();
    const writes = jest.spyOn(kv, "set");
    for (const msg of [
      new IssueSignSwitchTicketMsg("ix-1", "cardano-preview"),
      new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview"),
      new ClearSignSwitchTicketMsg(),
    ]) {
      await expect(router.send<unknown>(msg, false)).rejects.toThrow(
        "Permission rejected"
      );
    }
    expect(writes).not.toHaveBeenCalled();
    await expect(
      router.send(new IssueSignSwitchTicketMsg("", "cardano-preview"))
    ).rejects.toThrow("interactionId not set");
    await expect(
      router.send(new GetSignSwitchTicketValidMsg("ix-1", ""))
    ).rejects.toThrow("expectedChainId not set");
    await expect(
      router.send(new IssueSignSwitchTicketMsg("ix-1", "cardano-preview"))
    ).rejects.toThrow("authority is not on the requested chain");
    await router.send(new SelectSelectedChainMsg("cardano-preview"));
    await router.send(new IssueSignSwitchTicketMsg("ix-1", "cardano-preview"));
    await expect(
      router.send(new ClearSignSwitchTicketMsg(), false)
    ).rejects.toThrow("Permission rejected");
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview")
      )
    ).toEqual({ valid: true });
  });
  it.each([
    chain("cardano-preview"),
    chain("cardano-unknown", ["cardano"]),
    chain("cosmos-fake-1", ["cardano"]),
  ])(
    "ticket requires supported registered Cardano metadata: $chainId",
    async (invalid) => {
      const { service } = fixture();
      // Separate public registry fixture avoids replacing an existing embedded ID.
      const other = new ChainsService(
        new MemoryKVStore("invalid-ticket"),
        {
          kvStore: new MemoryKVStore("migration"),
          updaterKVStore: new MemoryKVStore("updater"),
        },
        [invalid],
        [],
        {
          organizationName: "public",
          repoName: "unused",
          branchName: "unused",
        },
        {} as never,
        {} as never,
        undefined
      );
      await expect(
        other.issueSignSwitchTicket("ix-1", invalid.chainId)
      ).rejects.toThrow("exact registered Cardano");
      await expect(
        service.issueSignSwitchTicket("ix-1", "cardano-preview-1")
      ).rejects.toThrow("exact registered Cardano");
    }
  );
  it("ticket issue/read serialize behind durable selection and cannot acknowledge a failed save", async () => {
    const { router, kv } = fixture();
    await router.send(new GetNetworkProjectionMsg());
    const entered = deferred(),
      release = deferred();
    jest.spyOn(kv, "set").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      throw new Error("ticket save failed");
    });
    const pending = router.send(new SelectSelectedChainMsg("cardano-preview"));
    const rejected = expect(pending).rejects.toThrow("ticket save failed");
    await entered.promise;
    let done = false;
    const issue = router
      .send(new IssueSignSwitchTicketMsg("ix-1", "cardano-preview"))
      .finally(() => {
        done = true;
      });
    const failedIssue = expect(issue).rejects.toThrow(
      "authority is not on the requested chain"
    );
    await Promise.resolve();
    expect(done).toBe(false);
    release.resolve();
    await rejected;
    await failedIssue;
    expect(
      await router.send(
        new GetSignSwitchTicketValidMsg("ix-1", "cardano-preview")
      )
    ).toEqual({ valid: false });
  });
});

describe("actual internal owner guarded network command", () => {
  const owner = (): SignSwitchOwnerStamp => ({
    bootId: "boot",
    vaultId: "A",
    accountIndex: 0,
    identityRevision: 1,
    vaultSessionEpoch: 1,
  });
  it("denies missing callback and external messages before hydration", async () => {
    const f = fixture();
    const spy = jest.spyOn(f.kv, "set");
    await expect(
      f.router.send(new GetSignSwitchContextMsg())
    ).rejects.toThrow();
    await expect(
      f.router.send(new GetSignSwitchContextMsg(), false)
    ).rejects.toThrow();
    await expect(
      f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preview",
          { chainId: "cosmos-1", revision: 1 },
          owner()
        ),
        false
      )
    ).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
  it.each([
    null,
    [],
    { chainId: "cosmos-1", revision: 0 },
    { chainId: "cosmos-1", revision: 1.1 },
    { chainId: "cosmos-1", revision: Number.MAX_SAFE_INTEGER + 1 },
  ])("malformed selection %j", async (selection) => {
    const f = fixture([], owner);
    const spy = jest.spyOn(f.kv, "set");
    await expect(
      f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preview",
          selection as never,
          owner()
        )
      )
    ).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
  it.each(["cosmos-1", "eip155:1", "cardano", "cardano-preview-0", "unknown"])(
    "select denies nonexact/nonCardano %s",
    async (target) => {
      const f = fixture([], owner);
      const context = await f.router.send(new GetSignSwitchContextMsg());
      const spy = jest.spyOn(f.kv, "set");
      await expect(
        f.router.send(
          new SelectSelectedChainIfCurrentMsg(
            target,
            context.selection,
            context.owner
          )
        )
      ).rejects.toThrow();
      expect(spy).not.toHaveBeenCalled();
    }
  );
  it.each(["cosmos-1", "eip155:1", "cardano-preprod"])(
    "exact own ticket compensation to %s; successor survives clear",
    async (target) => {
      const f = fixture([], owner);
      await f.router.send(new SelectSelectedChainMsg(target));
      const original = await f.router.send(new GetSignSwitchContextMsg());
      const selected = await f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preview",
          original.selection,
          original.owner
        )
      );
      if (selected.status !== "selected") throw Error("expected ACK");
      await f.router.send(
        new IssueSignSwitchTicketMsg("new-real-draft", "cardano-preview")
      );
      const compensated = await f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          target,
          selected.selection,
          original.owner,
          "compensate",
          {
            draftId: "new-real-draft",
            chainId: "cardano-preview",
            authorityRevision: selected.selection.revision,
          }
        )
      );
      expect(compensated.status).toBe("selected");
      expect(
        (await f.router.send(new GetNetworkProjectionMsg())).selection.chainId
      ).toBe(target);
      await f.router.send(new SelectSelectedChainMsg("cardano-preview"));
      await f.router.send(
        new IssueSignSwitchTicketMsg("successor", "cardano-preview")
      );
      await f.router.send(new ClearSignSwitchTicketMsg("new-real-draft"));
      expect(
        await f.router.send(
          new GetSignSwitchTicketValidMsg("successor", "cardano-preview")
        )
      ).toEqual({ valid: true });
    }
  );
  it("owner ABA/session/boot/account and network ABA reject with zero writes", async () => {
    let live = owner();
    const f = fixture([], () => live);
    const context = await f.router.send(new GetSignSwitchContextMsg());
    const spy = jest.spyOn(f.kv, "set");
    for (const change of [
      { identityRevision: 3 },
      { vaultSessionEpoch: 2 },
      { bootId: "restart" },
      { accountIndex: 7 },
      { vaultId: "B" },
    ]) {
      live = { ...owner(), ...change };
      await expect(
        f.router.send(
          new SelectSelectedChainIfCurrentMsg(
            "cardano-preview",
            context.selection,
            context.owner
          )
        )
      ).rejects.toThrow();
    }
    expect(spy).not.toHaveBeenCalled();
    live = owner();
    await f.router.send(new SelectSelectedChainMsg("cardano-preview"));
    await f.router.send(new SelectSelectedChainMsg(context.selection.chainId));
    spy.mockClear();
    expect(
      await f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preview",
          context.selection,
          context.owner
        )
      )
    ).toEqual({ status: "not_current" });
    expect(spy).not.toHaveBeenCalled();
  });
  it.each(["unknown", "cosmos", "cardano-preview-0"])(
    "invalid compensation target %s and newer ticket fail closed",
    async (target) => {
      const f = fixture([], owner);
      await f.router.send(new SelectSelectedChainMsg("cardano-preview"));
      const context = await f.router.send(new GetSignSwitchContextMsg());
      await f.router.send(
        new IssueSignSwitchTicketMsg("own", "cardano-preview")
      );
      const ticket = {
        draftId: "own",
        chainId: "cardano-preview",
        authorityRevision: context.selection.revision,
      };
      const spy = jest.spyOn(f.kv, "set");
      await expect(
        f.router.send(
          new SelectSelectedChainIfCurrentMsg(
            target,
            context.selection,
            context.owner,
            "compensate",
            ticket
          )
        )
      ).rejects.toThrow();
      await f.router.send(
        new IssueSignSwitchTicketMsg("newer", "cardano-preview")
      );
      await expect(
        f.router.send(
          new SelectSelectedChainIfCurrentMsg(
            "cosmos-1",
            context.selection,
            context.owner,
            "compensate",
            ticket
          )
        )
      ).rejects.toThrow();
      expect(spy).not.toHaveBeenCalled();
    }
  );
});

it.each([
  null,
  [],
  {
    bootId: "b",
    vaultId: "A",
    accountIndex: -1,
    identityRevision: 0,
    vaultSessionEpoch: 0,
  },
  {
    bootId: "b",
    vaultId: "A",
    accountIndex: 0x80000000,
    identityRevision: 0,
    vaultSessionEpoch: 0,
  },
  {
    bootId: "b",
    vaultId: "A",
    accountIndex: 0,
    identityRevision: -1,
    vaultSessionEpoch: 0,
  },
  {
    bootId: "b",
    vaultId: "A",
    accountIndex: 0,
    identityRevision: 0,
    vaultSessionEpoch: NaN,
  },
])("malformed owner %j denies before hydration", async (stamp) => {
  const f = fixture();
  const writes = jest.spyOn(f.kv, "set");
  await expect(
    f.router.send(
      new SelectSelectedChainIfCurrentMsg(
        "cardano-preview",
        { chainId: "cosmos-1", revision: 1 },
        stamp as never
      )
    )
  ).rejects.toThrow();
  expect(writes).not.toHaveBeenCalled();
});
it("registered Bitcoin/Starknet exact IDs denied in both modes", async () => {
  const stamp = {
    bootId: "b",
    vaultId: "A",
    accountIndex: 0,
    identityRevision: 1,
    vaultSessionEpoch: 1,
  };
  const f = fixture([], () => stamp, [
    {
      chainId: "bip122:test",
      chainName: "Bitcoin",
      linkedChainKey: "bitcoin",
      bitcoin: {
        chainId: "bip122:test",
        rpc: "https://invalid.example",
        rest: "https://invalid.example",
        bip44: { coinType: 0 },
        currencies: [],
      },
    },
    {
      chainId: "starknet:test",
      chainName: "Starknet",
      starknet: {
        chainId: "starknet:test",
        rpc: "https://invalid.example",
        currencies: [],
        ethContractAddress: "0x1",
        strkContractAddress: "0x2",
      },
    },
  ]);
  await f.router.send(new SelectSelectedChainMsg("cardano-preview"));
  const context = await f.router.send(new GetSignSwitchContextMsg());
  await f.router.send(
    new IssueSignSwitchTicketMsg("real-owned-context", "cardano-preview")
  );
  const writes = jest.spyOn(f.kv, "set");
  for (const target of ["bip122:test", "starknet:test"]) {
    expect(f.service.resolveRegisteredChainFamily(target)?.family).toBe(
      target.startsWith("bip") ? "bitcoin" : "starknet"
    );
    await expect(
      f.router.send(
        new SelectSelectedChainIfCurrentMsg(target, context.selection, stamp)
      )
    ).rejects.toThrow();
    await expect(
      f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          target,
          context.selection,
          stamp,
          "compensate",
          {
            draftId: "real-owned-context",
            chainId: "cardano-preview",
            authorityRevision: context.selection.revision,
          }
        )
      )
    ).rejects.toThrow();
  }
  expect(writes).not.toHaveBeenCalled();
});

it.each([
  ["compensate", undefined],
  ["compensate", []],
  [
    "compensate",
    { draftId: "draft", chainId: "cardano-preprod", authorityRevision: 1 },
  ],
  [
    "compensate",
    { draftId: "draft", chainId: "cardano-preview", authorityRevision: 2 },
  ],
  [
    "select",
    { draftId: "draft", chainId: "cardano-preview", authorityRevision: 1 },
  ],
  ["unknown", undefined],
])(
  "strict mode/ticket shape %s %j rejects before hydration",
  async (mode, ticket) => {
    const f = fixture();
    const writes = jest.spyOn(f.kv, "set");
    await expect(
      f.router.send(
        new SelectSelectedChainIfCurrentMsg(
          "cardano-preprod",
          { chainId: "cardano-preview", revision: 1 },
          {
            bootId: "boot",
            vaultId: "A",
            accountIndex: 0,
            identityRevision: 1,
            vaultSessionEpoch: 1,
          },
          mode as never,
          ticket as never
        )
      )
    ).rejects.toThrow();
    expect(writes).not.toHaveBeenCalled();
  }
);

describe("interactive network suggestion", () => {
  it("strictly completes two already-pending duplicate suggestions with one registry entry", async () => {
    const { service, router, opened, openedSecond, interaction } = fixture();
    await service.init();
    await service.afterInit();
    const request = chain("duplicate-cosmos-1");
    const first = router.send(new SuggestChainInfoMsg(request), false);
    const firstId = await opened.promise;
    const second = router.send(new SuggestChainInfoMsg(request), false);
    const operations = Promise.all([first, second]);
    void operations.catch(() => {});
    // Explicit open signal for the second pending operation instead of
    // polling the waiting array under scheduler pressure.
    const secondId = await Promise.race([
      openedSecond.promise,
      operations.then(() => {
        throw new Error(
          "Duplicate suggestion resolved before opening its approval"
        );
      }),
    ]);
    expect(secondId).toBeDefined();
    expect(secondId).not.toBe(firstId);
    expect(interaction.getInteractionWaitingDataArray()).toHaveLength(2);
    expect(
      interaction
        .getInteractionWaitingDataArray()
        .map(({ id }) => id)
        .sort()
    ).toEqual([firstId, secondId].sort());
    await router.send(new ApproveInteractionV2Msg(firstId, request, true));
    await router.send(new ApproveInteractionV2Msg(secondId, request, true));
    await operations;
    expect(
      (await router.send(new GetNetworkProjectionMsg())).selection
    ).toEqual({
      chainId: request.chainId,
      revision: 2,
    });
    expect(
      service
        .getChainInfos()
        .filter(({ chainId }) => chainId === request.chainId)
    ).toHaveLength(1);
    expect(interaction.getInteractionWaitingDataArray()).toEqual([]);
  });

  it("adds and selects an approved exact EIP-155 chain without changing the origin's EVM chain", async () => {
    const { service, router, opened, permission } = fixture();
    await service.init();
    await service.afterInit();
    const origin = "https://dapp.example";
    permission.addPermission(["eip155:1"], getBasicAccessPermissionType(), [
      origin,
    ]);
    permission.setCurrentChainIdForEVM([origin], "eip155:1");
    expect(permission.getCurrentChainIdForEVM(origin)).toBe("eip155:1");
    const request = { ...chain("eip155:42", [], 42), bip44: { coinType: 60 } };
    const suggestion = router.send(new SuggestChainInfoMsg(request), false);
    const id = await Promise.race([
      opened.promise,
      suggestion.then(() => {
        throw new Error("Suggestion resolved before opening approval");
      }),
    ]);
    const approval = router.send(
      new ApproveInteractionV2Msg(id, request, true)
    );
    await Promise.all([suggestion, approval]);
    expect(await service.getSelectedChain()).toBe(request.chainId);
    expect(permission.getCurrentChainIdForEVM(origin)).toBe("eip155:1");
  });

  it("leaves the current selection alone for an internal silent add", async () => {
    const { service, router, interaction } = fixture();
    await service.init();
    await service.afterInit();
    const before = await service.getSelectedChain();
    const request = {
      ...chain("silent-cosmos-1"),
      updateFromRepoDisabled: true,
    };
    await router.send(new SuggestChainInfoMsg(request));
    expect(service.hasChainInfo(request.chainId)).toBe(true);
    expect(await service.getSelectedChain()).toBe(before);
    expect(interaction.getInteractionWaitingDataArray()).toEqual([]);
  });

  it.each(["commit", "registry failure", "selection failure", "superseded"])(
    "acknowledges real router completion after %s",
    async (scenario) => {
      const { kv, service, router, opened, interaction } = fixture();
      await service.init();
      await service.afterInit();
      const before = (await router.send(new GetNetworkProjectionMsg()))
        .selection;
      const request = chain("new-cosmos-1");
      const response = chain("new-cosmos-2");
      const suggestion = router.send(new SuggestChainInfoMsg(request), false);
      const outcome = suggestion.then(
        () => undefined,
        (error: Error) => error.message
      );
      const id = await opened.promise;
      if (scenario === "superseded") {
        await router.send(new SelectSelectedChainMsg("cardano-preview"));
      }
      const save = kv.set.bind(kv);
      const entered = deferred();
      const release = deferred();
      const targetKey = scenario.endsWith("failure")
        ? NetworkAuthority.SNAPSHOT_KV_KEY
        : "suggestedChainInfo/chainInfos";
      const write = jest
        .spyOn(kv, "set")
        .mockImplementation(async (key, value) => {
          if (
            key === targetKey &&
            (!scenario.endsWith("failure") ||
              (value as { chainId?: string } | undefined)?.chainId ===
                (scenario === "selection failure"
                  ? response.chainId
                  : before.chainId))
          ) {
            entered.resolve();
            await release.promise;
            if (scenario.endsWith("failure")) throw new Error(scenario);
          }
          return save(key, value);
        });
      let finished = false;
      const approve = router
        .send(new ApproveInteractionV2Msg(id, response, true))
        .then(
          () => undefined,
          (error: Error) => error.message
        )
        .finally(() => {
          finished = true;
        });
      try {
        await entered.promise;
        expect(finished).toBe(false);
        await expect(
          router.send(new ApproveInteractionV2Msg(id, response, true))
        ).rejects.toThrow("no longer pending");
        release.resolve();
        const error = scenario.endsWith("failure") ? scenario : undefined;
        expect(await approve).toBe(error);
        expect(await outcome).toBe(error);
        const after = (await router.send(new GetNetworkProjectionMsg()))
          .selection;
        expect(after).toEqual(
          scenario === "superseded"
            ? { chainId: "cardano-preview", revision: before.revision + 1 }
            : scenario === "commit"
            ? { chainId: response.chainId, revision: before.revision + 1 }
            : before
        );
        expect(service.getChainInfo(response.chainId)?.chainId).toBe(
          scenario === "registry failure" ? undefined : response.chainId
        );
        expect(interaction.getInteractionWaitingDataArray()).toEqual([]);
        if (error) {
          write.mockRestore();
          const restarted = fixture([], undefined, [], kv);
          await restarted.service.init();
          await restarted.service.afterInit();
          expect(
            (await restarted.router.send(new GetNetworkProjectionMsg()))
              .selection
          ).toEqual(before);
          expect(
            restarted.service.getChainInfo(response.chainId)?.chainId
          ).toBe(
            scenario === "selection failure" ? response.chainId : undefined
          );
        }
      } finally {
        release.resolve();
        write.mockRestore();
      }
    }
  );

  it.each([false, true])(
    "keeps legacy acknowledgement while rejecting mismatched request identity (strict=%s)",
    async (strict) => {
      const { service, router, opened } = fixture();
      await service.init();
      await service.afterInit();
      const request = chain("new-cosmos-1");
      const response = chain("wrong-cosmos-1");
      const suggestion = router.send(new SuggestChainInfoMsg(request), false);
      const result = expect(suggestion).rejects.toThrow("does not match");
      const id = await opened.promise;
      const approval = router.send(
        new ApproveInteractionV2Msg(id, response, strict)
      );
      if (strict) await expect(approval).rejects.toThrow("does not match");
      else await expect(approval).resolves.toBeUndefined();
      await result;
      expect(service.hasChainInfo(response.chainId)).toBe(false);
    }
  );
});
