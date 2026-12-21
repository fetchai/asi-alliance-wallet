import { Env, MessageSender } from "@keplr-wallet/router";
import {
  DecideAccountSwitchMsg,
  GetAccountSwitchStateMsg,
  EnsureCompatibleAccountNetworkMsg,
  SwitchAccountMsg,
} from "./messages";
test("public address-only void request remains external; domain decisions/state/repair remain internal", () => {
  const external = new SwitchAccountMsg("addr1public");
  external.validateBasic();
  expect(external.approveExternal()).toBe(true);
  expect(external.type()).toBe("switch-account-msg");
  for (const message of [
    new DecideAccountSwitchMsg("interaction", "operation", true),
    new GetAccountSwitchStateMsg("interaction", "operation"),
    new EnsureCompatibleAccountNetworkMsg("vault", "cardano-preview", 3),
  ]) {
    message.validateBasic();
    expect(
      message.approveExternal(
        {} as Omit<Env, "requestInteraction">,
        {} as MessageSender
      )
    ).toBe(false);
  }
});
test("invalid captured identities/revisions fail closed", () => {
  for (const message of [
    new DecideAccountSwitchMsg("", "operation", true),
    new GetAccountSwitchStateMsg("interaction", ""),
    new EnsureCompatibleAccountNetworkMsg("vault", "cardano-preview", NaN),
    new EnsureCompatibleAccountNetworkMsg("vault", "cardano-preview", 0),
  ])
    expect(() => message.validateBasic()).toThrow();
});
