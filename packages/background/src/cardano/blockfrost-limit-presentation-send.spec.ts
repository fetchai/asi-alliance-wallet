import { encodeCardanoSendError } from "./blockfrost-limit-presentation";
import { parseCardanoUiError } from "@keplr-wallet/cardano";
it.each(["builtin", "custom"] as const)(
  "encodes current %s quota without raw diagnostics, even before recent telemetry",
  (source) => {
    const encoded = encodeCardanoSendError(
      { status: 402, message: "private-project-id" },
      {
        activeKeySource: source,
        showBuiltinLimitCta: false,
        showUserKeyLimitWarning: false,
      }
    );
    expect(parseCardanoUiError(encoded!).code).toBe(
      source === "builtin"
        ? "blockfrost_builtin_limit"
        : "blockfrost_user_limit"
    );
    expect(encoded).not.toContain("private-project-id");
  }
);
it("burst429 never gets sticky quota code; none has no builtin/custom CTA", () => {
  expect(
    encodeCardanoSendError(
      { status: 429, message: "quota" },
      {
        activeKeySource: "builtin",
        showBuiltinLimitCta: true,
        showUserKeyLimitWarning: false,
      }
    )
  ).toBeUndefined();
  expect(encodeCardanoSendError({ status: 402 })).toBe(
    "blockfrost_quota_exceeded"
  );
});

it("readiness timeout uses existing sticky quota presentation but does not manufacture quota", () => {
  const error = new Error("Timeout has occurred");
  expect(
    encodeCardanoSendError(error, {
      activeKeySource: "builtin",
      showBuiltinLimitCta: true,
      showUserKeyLimitWarning: false,
    })
  ).toContain("cardano_ui_error:blockfrost_builtin_limit:");
  expect(
    encodeCardanoSendError(error, {
      activeKeySource: "builtin",
      showBuiltinLimitCta: false,
      showUserKeyLimitWarning: false,
    })
  ).toBeUndefined();
});
