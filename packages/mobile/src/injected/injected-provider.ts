import { InjectedKeplr } from "@keplr-wallet/provider";
import { KeplrMode } from "@keplr-wallet/types";

export class RNInjectedKeplr extends InjectedKeplr {
  static parseWebviewMessage(message: any): any {
    if (message && typeof message === "string") {
      try {
        return JSON.parse(message);
      } catch {
        // noop
      }
    }

    return message;
  }

  constructor(version: string, mode: KeplrMode) {
    const webViewWindow: Window & {
      ReactNativeWebView?: { postMessage(message: string): void };
    } = window;
    super(
      undefined,
      version,
      mode,
      () => undefined,
      () => undefined,
      {
        addMessageListener: (fn: (e: any) => void) =>
          window.addEventListener("message", fn),
        removeMessageListener: (fn: (e: any) => void) =>
          window.removeEventListener("message", fn),
        postMessage: (message) => {
          const bridge = webViewWindow.ReactNativeWebView;
          if (!bridge) {
            throw new Error("React Native WebView bridge is unavailable");
          }
          bridge.postMessage(JSON.stringify(message));
        },
      },
      RNInjectedKeplr.parseWebviewMessage,
      undefined,
      { id: "keplr", name: "Keplr", icon: "" }
    );
  }
}
