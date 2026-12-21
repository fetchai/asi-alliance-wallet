import { TokensStore } from "../../../../../../stores-core/src/core/tokens";
import { InteractionStore } from "../../../../../../stores-core/src/core/interaction/interaction";
import { InteractionService } from "../../../../../../background/src/interaction/service";
import { init } from "../../../../../../background/src/interaction/init";
import { ExtensionGuards } from "@keplr-wallet/router-extension";
import { Router } from "@keplr-wallet/router";
import { runInAction } from "mobx";

class TestRouter extends Router {
  protected attachHandler() {}
  protected detachHandler() {}
  send(msg: any) {
    return this.handleMessage(
      {
        type: msg.type(),
        msg: {
          ...JSON.parse(JSON.stringify(msg)),
          origin: "https://public.example",
        },
      },
      { id: "public-test", url: "https://public.example" }
    );
  }
}

const currency = {
  type: "cw20",
  contractAddress: "public-contract",
  coinDenom: "TKN",
  coinMinimalDenom: "tkn",
  coinDecimals: 6,
} as const;
function waiting(
  id = "token-1",
  chainId: any = "dorado-1",
  type = "suggest-token-cw20"
) {
  return {
    id,
    type,
    data: { chainId, contractAddress: "public-contract" },
    isInternal: false,
  } as any;
}

async function fixture(data = [waiting()]) {
  const calls: any[] = [];
  const router = new TestRouter((sender) => ({
    sender,
    isInternalMsg: true,
    requestInteraction: async () => {
      throw Error("unexpected native request");
    },
  }));
  const service = new InteractionService(
    { sendMessage: async () => undefined } as any,
    {} as any
  );
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  init(router, service);
  await router.listen("background");
  const approved = jest.fn();
  const rejected = jest.fn();
  for (const d of data) {
    (service as any).waitingMap.set(d.id, d);
    (service as any).resolverMap.set(d.id, {
      onApprove: approved,
      onReject: rejected,
    });
  }
  const requester = {
    sendMessage: async (_port: string, msg: any) => {
      calls.push(msg);
      if (
        msg.type() === "GetAllTokenInfosMsg" ||
        msg.type() === "GetAllERC20TokenInfosMsg"
      )
        return {};
      return router.send(msg);
    },
  };
  const interaction = new InteractionStore(
    new TestRouter((sender) => ({ sender, isInternalMsg: true } as any)),
    requester as any
  );
  await interaction.init();
  const store = new TokensStore(
    { addEventListener: () => {} },
    requester as any,
    { chainInfos: [], modularChainInfoImpls: [] } as any,
    {} as any,
    {} as any,
    interaction
  );
  await store.init();
  return { store, interaction, calls, approved, rejected, service };
}

describe("actual TokensStore / InteractionStore / Router", () => {
  it("approve rejects chain drift without forwarding", async () => {
    const f = await fixture([waiting("token-1", "other-1")]);
    await expect(
      f.store.approveSuggestedTokenWithProceedNext(
        "token-1",
        currency,
        () => {},
        { expectedChainId: "dorado-1" }
      )
    ).rejects.toThrow(/chain id changed/);
    expect(f.approved).not.toHaveBeenCalled();
  });
  it("approve rejects replaced ID without forwarding", async () => {
    const f = await fixture();
    await expect(
      f.store.approveSuggestedTokenWithProceedNext("old", currency, () => {}, {
        expectedChainId: "dorado-1",
      })
    ).rejects.toThrow(/replaced/);
    expect(f.approved).not.toHaveBeenCalled();
  });
  it("matching approve forwards captured currency through actual Router", async () => {
    const f = await fixture();
    await f.store.approveSuggestedTokenWithProceedNext(
      "token-1",
      currency,
      () => {},
      { expectedChainId: "dorado-1" }
    );
    expect(f.approved).toHaveBeenCalledWith(currency);
    expect(
      f.calls.filter((m) => m.type() === "approve-interaction").map((m) => m.id)
    ).toEqual(["token-1"]);
  });
  it("reject replaced ID cannot forward", async () => {
    const f = await fixture();
    await expect(
      f.store.rejectSuggestedToken("old", () => {}, {
        expectedChainId: "dorado-1",
      })
    ).rejects.toThrow(/replaced/);
    expect(f.rejected).not.toHaveBeenCalled();
  });
  it("matching reject forwards exact ID through actual Router", async () => {
    const f = await fixture();
    await f.store.rejectSuggestedToken("token-1", () => {}, {
      expectedChainId: "dorado-1",
    });
    expect(f.rejected).toHaveBeenCalledTimes(1);
    expect(
      f.calls.filter((m) => m.type() === "reject-interaction").map((m) => m.id)
    ).toEqual(["token-1"]);
  });
  it.each([undefined, {}, Object.create({ expectedChainId: "dorado-1" })])(
    "reject requires own expected chain options %p",
    async (options) => {
      const f = await fixture();
      await expect(
        f.store.rejectSuggestedToken("token-1", () => {}, options as any)
      ).rejects.toThrow(/required/);
      expect(f.rejected).not.toHaveBeenCalled();
    }
  );
  it.each([
    undefined,
    {},
    { expectedChainId: undefined },
    { expectedChainId: "" },
  ])("approve rejects malformed binding %p", async (options) => {
    const f = await fixture();
    await expect(
      f.store.approveSuggestedTokenWithProceedNext(
        "token-1",
        currency,
        () => {},
        options as any
      )
    ).rejects.toThrow(/required/);
    expect(f.approved).not.toHaveBeenCalled();
  });
  it.each([
    [undefined, "dorado-1"],
    ["dorado-1", undefined],
    ["dorado-1", "other-1"],
  ])("reject checks strict payload %p→%p", async (expected, now) => {
    const d = waiting();
    d.data.chainId = now;
    const f = await fixture([d]);
    await expect(
      f.store.rejectSuggestedToken("token-1", () => {}, {
        expectedChainId: expected,
      })
    ).rejects.toThrow(/chain id changed/);
    expect(f.rejected).not.toHaveBeenCalled();
  });
  it("explicit unchanged missing chain safely rejects", async () => {
    const d = waiting();
    delete d.data.chainId;
    const f = await fixture([d]);
    await f.store.rejectSuggestedToken("token-1", () => {}, {
      expectedChainId: undefined,
    });
    expect(f.rejected).toHaveBeenCalledTimes(1);
  });
  it("missing waiting cannot approve or reject", async () => {
    const f = await fixture([]);
    await expect(
      f.store.rejectSuggestedToken("token-1", () => {}, {
        expectedChainId: undefined,
      })
    ).rejects.toThrow(/No suggested/);
    await expect(
      f.store.approveSuggestedTokenWithProceedNext(
        "token-1",
        currency,
        () => {},
        { expectedChainId: "dorado-1" }
      )
    ).rejects.toThrow(/No suggested/);
  });
  it("duplicate click delegates suppression to actual InteractionStore", async () => {
    const f = await fixture();
    const after = jest.fn();
    await Promise.all(
      [1, 2].map(() =>
        f.store.approveSuggestedTokenWithProceedNext(
          "token-1",
          currency,
          after,
          { expectedChainId: "dorado-1" }
        )
      )
    );
    expect(f.approved).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
  });
  it("first CW20 retains precedence over ERC20 and rejects out-of-order action", async () => {
    const f = await fixture([
      waiting("evm", "eip155:1", "suggest-token-erc20"),
      waiting(),
    ]);
    expect(f.store.waitingSuggestedToken?.id).toBe("token-1");
    await expect(
      f.store.rejectSuggestedToken("evm", () => {}, {
        expectedChainId: "eip155:1",
      })
    ).rejects.toThrow(/replaced/);
    runInAction(() => {
      f.interaction.data = [];
    });
  });
});
