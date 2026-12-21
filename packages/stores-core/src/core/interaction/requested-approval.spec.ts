// Restrict the package barrel to its exact production interaction/permission exports.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/src/interaction/messages"),
  ...jest.requireActual("../../../../background/src/interaction/foreground"),
  ...jest.requireActual("../../../../background/src/permission/types"),
  ...jest.requireActual("../../../../background/src/permission/messages"),
}));
import { webcrypto } from "crypto";
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
import { InteractionStore } from "./interaction";
import { SignInteractionStore } from "./sign";
import { SignEthereumInteractionStore } from "./eth-sign";
import { PermissionStore } from "./permission";
import { InteractionService } from "../../../../background/build/interaction/service";
import { init } from "../../../../background/build/interaction/init";
import { ExtensionGuards } from "../../../../router-extension/build/guard/extension";
import { Router, JSONUint8Array } from "@keplr-wallet/router";
import { SignDocWrapper } from "@keplr-wallet/cosmos";
import { runInAction } from "mobx";

class TestRouter extends Router {
  protected attachHandler() {}
  protected detachHandler() {}
  async send(msg: any) {
    return JSONUint8Array.unwrap(
      await this.handleMessage(
        {
          type: msg.type(),
          msg: JSONUint8Array.wrap({
            ...msg,
            origin: "https://public.example",
          }),
        },
        { id: "public-test", url: "https://public.example" }
      )
    );
  }
}
const doc = {
  chain_id: "cosmos-1",
  account_number: "0",
  sequence: "0",
  fee: { gas: "0", amount: [] },
  msgs: [],
  memo: "public",
};
const cosmos = (id = "sign-a", chainId = "cosmos-1") => ({
  id,
  type: "request-sign-cosmos",
  isInternal: false,
  data: {
    chainId,
    mode: "amino",
    signDoc: { ...doc, chain_id: chainId },
    signOptions: {},
    keyType: "mnemonic",
    keyInsensitive: {},
    origin: "https://public.example",
    signer: "public",
    pubKey: new Uint8Array(),
  },
});
const viewing = (
  id = "view-a",
  chainIds = ["secret-1"],
  marker = "secret20-viewing-key"
) => ({
  id,
  type: "permission",
  isInternal: false,
  data: {
    chainIds,
    type: "public-permission",
    origins: ["https://public.example"],
    options: {
      permissionTypeForMessage: marker,
      interactionData: { contractAddress: "secret1public" },
    },
  },
});
async function fixture(data: any[], afterInteraction?: jest.Mock) {
  const router = new TestRouter((sender) => ({
    sender,
    isInternalMsg: true,
    requestInteraction: async () => {
      throw Error("unexpected native request");
    },
  }));
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  const service = new InteractionService(
    { sendMessage: async () => undefined } as any,
    {} as any
  );
  init(router, service);
  await router.listen("background");
  const approved = jest.fn(),
    rejected = jest.fn();
  const ids = new Map<string, string>();
  for (const item of data) {
    const pending = service.waitApproveV2(
      {
        isInternalMsg: true,
        sender: { tab: { id: 1, windowId: 1 } },
        requestInteraction: async (_uri: string, msg: any) => {
          ids.set(item.id, msg.data.id);
        },
      } as any,
      "/test",
      item.type,
      item.data,
      (res: any) => {
        approved(res);
        if (item.approvalError) throw new Error(item.approvalError);
        return res;
      }
    );
    void pending.catch((error) => {
      rejected(error);
    });
    for (let turn = 0; turn < 20 && !ids.has(item.id); turn++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (!ids.has(item.id))
      throw Error(
        "fixture dispatch missing: " + String(rejected.mock.calls[0]?.[0])
      );
  }
  const calls: any[] = [];
  const requester = {
    sendMessage: async (_port: string, msg: any) => {
      calls.push(msg);
      return router.send(msg);
    },
  };
  const interaction = new InteractionStore(
    new TestRouter((sender) => ({ sender, isInternalMsg: true } as any)),
    requester as any,
    afterInteraction
  );
  await interaction.init();
  const permissions = new PermissionStore(
    interaction,
    { syncPermissionsFromBackground: async () => {} } as any,
    requester as any
  );
  return {
    id: (name: string) => ids.get(name) ?? name,
    interaction,
    service,
    approved,
    rejected,
    calls,
    sign: new SignInteractionStore(interaction),
    eth: new SignEthereumInteractionStore(interaction),
    permissions,
  };
}
it("actual Cosmos store/InteractionStore/router approves requested payload", async () => {
  const f = await fixture([cosmos()]);
  const after = jest.fn();
  await f.sign.approveWithProceedNext(
    f.id("sign-a"),
    SignDocWrapper.fromAminoSignDoc(doc),
    undefined,
    after,
    { validate: () => {} }
  );
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.approved.mock.calls[0][0].newSignDoc.chain_id).toBe("cosmos-1");
  expect(after).toHaveBeenCalledWith(false);
});
it("actual EVM store/router approves unchanged signing bytes", async () => {
  const f = await fixture([
    { ...cosmos("eth-a", "eip155:1"), type: "request-sign-ethereum" },
  ]);
  const bytes = new Uint8Array([1, 2, 3]);
  await f.eth.approveWithProceedNext(f.id("eth-a"), bytes, undefined, () => {});
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.approved.mock.calls[0][0].signingData).toEqual(
    new Uint8Array([1, 2, 3])
  );
});
it("rejects absent/replaced action and strict signDoc mismatch without router write", async () => {
  const f = await fixture([cosmos()]);
  await expect(
    f.sign.approveWithProceedNext(
      "old",
      SignDocWrapper.fromAminoSignDoc(doc),
      undefined,
      () => {}
    )
  ).rejects.toThrow("interaction_replaced");
  await expect(f.sign.rejectWithProceedNext("old", () => {})).rejects.toThrow(
    "interaction_replaced"
  );
  await expect(
    f.sign.approveWithProceedNext(
      f.id("sign-a"),
      SignDocWrapper.fromAminoSignDoc({ ...doc, chain_id: "cosmos-2" }),
      undefined,
      () => {}
    )
  ).rejects.toThrow("chain_changed");
  expect(f.approved).not.toHaveBeenCalled();
  expect(f.rejected).not.toHaveBeenCalled();
});
it.each(["wallet", "request", "chain"])(
  "rechecks %s after preDelay and before real dispatch",
  async (mode) => {
    const f = await fixture([cosmos()]);
    let valid = true;
    const pending = f.sign.approveWithProceedNext(
      f.id("sign-a"),
      SignDocWrapper.fromAminoSignDoc(doc),
      undefined,
      () => {},
      {
        preDelay: 20,
        validate: () => {
          if (!valid) throw Error("wallet_changed");
        },
      }
    );
    runInAction(() => {
      if (mode === "wallet") valid = false;
      if (mode === "request") f.interaction.data = [cosmos("next") as any];
      if (mode === "chain")
        f.interaction.data = [cosmos("sign-a", "cosmos-2") as any];
    });
    await expect(pending).rejects.toThrow();
    expect(f.approved).not.toHaveBeenCalled();
    expect(
      f.calls.filter((msg) => msg.type() === "approve-interaction-v2")
    ).toHaveLength(0);
  }
);
it("typed viewing approval preserves unrelated generic permission and reports successor", async () => {
  const f = await fixture([
    viewing("basic", ["cosmos-1"], "basic"),
    viewing(),
    viewing("view-b"),
  ]);
  const after = jest.fn();
  await f.permissions.actOnViewingKeyRequest(
    f.id("view-a"),
    "secret-1",
    true,
    () => {},
    after
  );
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(after).toHaveBeenCalledWith(true);
  expect(f.permissions.waitingPermissionDatas.map((item) => item.id)).toEqual([
    f.id("basic"),
    f.id("view-b"),
  ]);
});
it("typed viewing rejects changed id/chain/wallet and rejects malformed captured requests safely", async () => {
  const f = await fixture([viewing()]);
  for (const [id, chain] of [
    ["old", "secret-1"],
    [f.id("view-a"), "secret-2"],
  ])
    await expect(
      f.permissions.actOnViewingKeyRequest(
        id,
        chain,
        true,
        () => {},
        () => {}
      )
    ).rejects.toThrow("interaction_replaced");
  await expect(
    f.permissions.actOnViewingKeyRequest(
      f.id("view-a"),
      "secret-1",
      true,
      () => {
        throw Error("locked");
      },
      () => {}
    )
  ).rejects.toThrow("locked");
  expect(f.approved).not.toHaveBeenCalled();
  const g = await fixture([viewing("invalid", [])]);
  await g.permissions.actOnViewingKeyRequest(
    g.id("invalid"),
    [],
    false,
    () => {},
    () => {}
  );
  expect(g.rejected).toHaveBeenCalledTimes(1);
});

it("strict approval removes only its failed ID and advances the retained queue after acknowledgement", async () => {
  const afterInteraction = jest.fn();
  const f = await fixture(
    [{ ...cosmos(), approvalError: "synthetic commit failure" }, viewing()],
    afterInteraction
  );
  const failed = f.id("sign-a");
  const next = f.id("view-a");
  const after = jest.fn();

  await expect(
    f.interaction.approveWithProceedNextV2(failed, {}, after, {
      requireCompletion: true,
      postDelay: 0,
    })
  ).rejects.toThrow("synthetic commit failure");
  expect(after).not.toHaveBeenCalled();
  expect(afterInteraction).not.toHaveBeenCalled();
  expect(f.interaction.getData(failed)).toBeUndefined();
  expect(f.interaction.getData(next)?.id).toBe(next);

  await expect(
    f.interaction.approveWithProceedNextV2(failed, {}, after, {
      requireCompletion: true,
    })
  ).rejects.toThrow("no longer pending");
  expect(f.interaction.proceedToNextInteraction()).toBe(true);
  expect(afterInteraction).toHaveBeenCalledWith(
    expect.objectContaining({ id: next })
  );
  await f.interaction.rejectWithProceedNext(next, () => {});
});

it.each(["first fails", "second fails", "second stale", "all succeed"])(
  "strict batch observes each response and keeps untouched IDs when %s",
  async (scenario) => {
    const f = await fixture([
      {
        ...cosmos("first"),
        approvalError: scenario === "first fails" ? "commit failed" : undefined,
      },
      {
        ...cosmos("second"),
        approvalError:
          scenario === "second fails" ? "commit failed" : undefined,
      },
      cosmos("third"),
      viewing("unrelated"),
    ]);
    const first = f.id("first");
    const second = f.id("second");
    const third = f.id("third");
    const unrelated = f.id("unrelated");
    if (scenario === "second stale") f.service.reject(second);
    const after = jest.fn();
    const approval = f.interaction.approveWithProceedNextV2(
      [first, second, third],
      {},
      after,
      { requireCompletion: true, postDelay: 0 }
    );
    const complete = scenario === "all succeed";
    if (complete) {
      await approval;
      expect(after).toHaveBeenCalledWith(true);
    } else {
      await expect(approval).rejects.toThrow(
        scenario === "second stale" ? "no longer pending" : "commit failed"
      );
      expect(after).not.toHaveBeenCalled();
    }
    const sent = f.calls.filter(
      (msg) => msg.type() === "approve-interaction-v2"
    );
    expect(sent.map((msg) => msg.id)).toEqual(
      complete
        ? [first, second, third]
        : scenario === "first fails"
        ? [first]
        : [first, second]
    );
    expect(sent.every((msg) => msg.requireCompletion === true)).toBe(true);
    expect(f.interaction.getData(first)).toBeUndefined();
    expect(Boolean(f.interaction.getData(second))).toBe(
      scenario === "first fails"
    );
    expect(Boolean(f.interaction.getData(third))).toBe(!complete);
    expect(f.interaction.getData(unrelated)?.id).toBe(unrelated);
    for (const id of [second, third, unrelated]) f.service.reject(id);
  }
);
