import { getCardanoHandler } from "./handler";
import { GetCardanoProviderStatusMsg } from "./messages";
import { CardanoService } from "./service";
it.each([
  "ready",
  "provider_unavailable",
  "blockfrost_rate_limited",
  "locked",
  "not_ready",
])(
  "bounded provider status keeps safe %s semantics without history/sync APIs",
  async (state) => {
    const getProviderStatus = jest.fn().mockResolvedValue({
      chainId: "cardano-preview",
      configGeneration: 3,
      state,
      configSource: "builtin",
    });
    const handler = getCardanoHandler({
      getProviderStatus,
    } as unknown as CardanoService);
    expect(
      await handler(
        { isInternalMsg: true } as never,
        new GetCardanoProviderStatusMsg("cardano-preview")
      )
    ).toMatchObject({ state, configGeneration: 3 });
    expect(() =>
      handler(
        { isInternalMsg: false } as never,
        new GetCardanoProviderStatusMsg("cardano-preview")
      )
    ).toThrow("internal");
    expect(getProviderStatus).toHaveBeenCalledTimes(1);
  }
);

import { BuildSendAdaTxDraftMsg } from "./messages";
it.each([true, false])(
  "existing coordinator readiness timeout only maps to quota when current presentation is sticky=%s",
  async (recent) => {
    const buildSendAdaTxDraft = jest
      .fn()
      .mockRejectedValue(new Error("Timeout has occurred"));
    const getLimitPresentation = jest.fn().mockReturnValue({
      activeKeySource: "builtin",
      showBuiltinLimitCta: recent,
      showUserKeyLimitWarning: false,
    });
    const handler = getCardanoHandler({
      buildSendAdaTxDraft,
      getLimitPresentation,
    } as unknown as CardanoService);
    await expect(
      handler(
        { isInternalMsg: true } as never,
        new BuildSendAdaTxDraftMsg(
          "public-address",
          "1000000",
          undefined,
          "cardano-preview"
        )
      )
    ).rejects.toThrow(
      recent
        ? "cardano_ui_error:blockfrost_builtin_limit:"
        : "Timeout has occurred"
    );
    expect(getLimitPresentation).toHaveBeenCalledWith("cardano-preview", false);
    expect(buildSendAdaTxDraft).toHaveBeenCalledTimes(1);
  }
);
