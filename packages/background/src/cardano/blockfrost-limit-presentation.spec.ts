import { getBlockfrostLimitPresentation } from "./blockfrost-limit-presentation";
import { resetBlockfrostRateLimitTelemetry } from "@keplr-wallet/cardano";
describe("Blockfrost effective key presentation", () => {
  const original = process.env;
  beforeEach(() => {
    process.env = {
      ...original,
      BLOCKFROST_PROJECT_ID_PREPROD: "public-builtin",
    };
    resetBlockfrostRateLimitTelemetry("Preprod");
  });
  afterAll(() => {
    process.env = original;
  });
  it("shows built-in CTA when rate limited on built-in key", () => {
    expect(getBlockfrostLimitPresentation("preprod", undefined, true)).toEqual({
      activeKeySource: "builtin",
      showBuiltinLimitCta: true,
      showUserKeyLimitWarning: false,
    });
  });
  it("shows user-key warning when rate limited on custom key", () => {
    expect(
      getBlockfrostLimitPresentation(
        "preprod",
        { useCustomKey: true, projectId: "public-custom" },
        true
      )
    ).toEqual({
      activeKeySource: "custom",
      showBuiltinLimitCta: false,
      showUserKeyLimitWarning: true,
    });
  });
  it("shows neither CTA nor warning when no recent rate limit", () => {
    expect(getBlockfrostLimitPresentation("preprod")).toMatchObject({
      showBuiltinLimitCta: false,
      showUserKeyLimitWarning: false,
    });
  });
  it("disabled custom uses builtin and missing config shows neither CTA nor warning", () => {
    expect(
      getBlockfrostLimitPresentation(
        "preprod",
        { useCustomKey: false, projectId: "public-custom" },
        true
      ).activeKeySource
    ).toBe("builtin");
    delete process.env["BLOCKFROST_PROJECT_ID_PREPROD"];
    delete process.env["BLOCKFROST_API_KEY"];
    expect(getBlockfrostLimitPresentation("preprod", undefined, true)).toEqual({
      activeKeySource: "none",
      showBuiltinLimitCta: false,
      showUserKeyLimitWarning: false,
    });
  });
});
