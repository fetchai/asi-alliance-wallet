import { MessageRegistry, Router } from "@keplr-wallet/router";
import { init } from "./init";
import {
  SelectSelectedChainMsg,
  SetSelectedChainMsg,
  SwitchNetworkByChainIdMsg,
} from "./messages";

class RegistrationRouter extends Router {
  parse(message: { type: string; msg: object }) {
    return this.msgRegistry.parseMessage(message);
  }
  protected attachHandler(): void {}
  protected detachHandler(): void {}
}

describe("legacy selection compatibility", () => {
  it("actual init retains the legacy internal void message registration", () => {
    const router = new RegistrationRouter((sender) => ({
      sender,
      isInternalMsg: true,
      requestInteraction: async () => {
        throw new Error("Registration must not request interaction");
      },
    }));
    // Registration does not invoke services; actual service/Router execution is in wire-authority.spec.
    init(router, undefined as never, undefined as never, undefined as never);
    const decoded = router.parse({
      type: "set-selected-chain",
      msg: { chainId: "cosmos-1" },
    });
    expect(decoded).toBeInstanceOf(SetSelectedChainMsg);
    expect(decoded.approveExternal({} as never, {} as never)).toBe(false);
  });
  it("limited registry rejects unregistered legacy input; registered legacy remains internal-only", () => {
    const registry = new MessageRegistry();
    registry.registerMessage(SelectSelectedChainMsg);
    registry.registerMessage(SwitchNetworkByChainIdMsg);
    expect(() =>
      registry.parseMessage({
        type: "set-selected-chain",
        msg: { chainId: "cosmos-1" },
      })
    ).toThrow("Unregistered msg type set-selected-chain");
    registry.registerMessage(SetSelectedChainMsg);
    expect(
      registry
        .parseMessage({
          type: "set-selected-chain",
          msg: { chainId: "cosmos-1" },
        })
        .approveExternal({} as never, {} as never)
    ).toBe(false);
    expect(
      new SelectSelectedChainMsg("cosmos-1").approveExternal(
        {} as never,
        {} as never
      )
    ).toBe(false);
  });
});
