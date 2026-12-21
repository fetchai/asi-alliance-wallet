import {
  APP_PORT,
  BACKGROUND_PORT,
  KeplrError,
  Message,
} from "@keplr-wallet/router";
import { RNEnv } from "./env";
import { RNRouterBackground, RNRouterUI } from "./rn-router";
import { RNMessageRequesterInternal } from "./requester";
import { WCMessageRequester } from "../stores/wallet-connect/msg-requester";

class ProbeInteraction extends Message<string> {
  static type() {
    return "mobile-test-interaction";
  }

  type() {
    return ProbeInteraction.type();
  }

  route() {
    return ProbeInteraction.type();
  }

  validateBasic() {
    // No payload to validate.
  }
}

describe("mobile router environment", () => {
  it("preserves the external sender and delivers an interaction to the UI as internal", async () => {
    const externalSender = {
      id: "react-native",
      url: "https://keplr_wc_virtual.test-session",
      tab: undefined,
    };
    const externalEnv = RNEnv.produceEnv(externalSender);
    expect(externalEnv.sender).toBe(externalSender);
    expect(externalEnv.isInternalMsg).toBe(false);

    const router = new RNRouterUI(RNEnv.produceEnv);
    router.registerMessage(ProbeInteraction);
    router.addHandler(ProbeInteraction.type(), async (env, msg) => {
      expect(env.sender).toMatchObject({
        id: "react-native",
        url: "react-native://internal",
      });
      expect(env.isInternalMsg).toBe(true);
      expect(msg).toBeInstanceOf(ProbeInteraction);
      return "delivered";
    });
    await router.listen(APP_PORT);

    try {
      await expect(
        externalEnv.requestInteraction("/sign", new ProbeInteraction())
      ).resolves.toBe("delivered");
    } finally {
      router.unlisten();
    }
  });

  it("preserves a structured error through both native requesters", async () => {
    const router = new RNRouterBackground(RNEnv.produceEnv);
    router.registerMessage(ProbeInteraction);
    router.addHandler(ProbeInteraction.type(), async (env) => {
      throw new KeplrError("committed", 101, env.sender.url);
    });
    await router.listen(BACKGROUND_PORT);

    try {
      const internal = new RNMessageRequesterInternal();
      const walletConnect = new WCMessageRequester(
        RNRouterBackground.EventEmitter,
        "test-session"
      );
      for (const [requester, origin] of [
        [internal, "react-native://internal"],
        [
          walletConnect,
          WCMessageRequester.getVirtualSessionURL("test-session"),
        ],
      ] as const) {
        const failure = requester.sendMessage(
          BACKGROUND_PORT,
          new ProbeInteraction()
        );
        await expect(failure).rejects.toBeInstanceOf(KeplrError);
        await expect(failure).rejects.toMatchObject({
          module: "committed",
          code: 101,
          message: origin,
        });
      }
    } finally {
      router.unlisten();
    }
  });

  it("rejects requests queued during a failed startup and subsequent requests", async () => {
    const router = new RNRouterBackground(RNEnv.produceEnv);
    let failStartup!: (error: Error) => void;
    const startup = new Promise<void>((_, reject) => {
      failStartup = reject;
    });
    const listen = router.listen(BACKGROUND_PORT, () => startup);
    const requester = new RNMessageRequesterInternal();
    const pending = requester.sendMessage(
      BACKGROUND_PORT,
      new ProbeInteraction()
    );
    try {
      const failed = Promise.all([
        expect(listen).rejects.toThrow("startup failed"),
        expect(pending).rejects.toThrow("startup failed"),
      ]);
      failStartup(new Error("startup failed"));
      await failed;
      await expect(
        requester.sendMessage(BACKGROUND_PORT, new ProbeInteraction())
      ).rejects.toThrow("startup failed");
      expect(router.isInitialized).toBe(false);
    } finally {
      router.unlisten();
    }
  });
});
