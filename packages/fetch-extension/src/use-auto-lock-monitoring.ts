import { useStore } from "./stores";
import { useLayoutEffect } from "react";
import {
  GetAutoLockStateMsg,
  StartAutoLockMonitoringMsg,
} from "@keplr-wallet/background";
import { InExtensionMessageRequester } from "@keplr-wallet/router-extension";
import { BACKGROUND_PORT } from "@keplr-wallet/router";

// CONTRACT: Use with `observer`
export const useAutoLockMonitoring = () => {
  const { keyRingStore } = useStore();

  useLayoutEffect(() => {
    let cancelled = false;
    const requester = new InExtensionMessageRequester();
    const listener = async (newState: string) => {
      if (newState !== "locked") return;
      try {
        const res = await requester.sendMessage(
          BACKGROUND_PORT,
          new GetAutoLockStateMsg()
        );

        if (!cancelled && (res.lockOnSleep || res.duration > 0)) {
          // view가 켜져있으면 자동으로 lock이 되지 않지만
          // 컴퓨터가 sleep이 되었을때 lock되는건 view에서 처리할 수 없다.
          // 이 경우 view가 꺼지지 않은 상태로 keyring이 lock되면 어차피 정상 작동할 수 없으므로 window를 닫는다.
          window.close();
        }
      } catch {
        // The background may be shutting down while the view is closing.
      }
    };

    browser.idle.onStateChanged.addListener(listener);

    return () => {
      cancelled = true;
      browser.idle.onStateChanged.removeListener(listener);
    };
  }, []);

  useLayoutEffect(() => {
    if (keyRingStore.status !== "unlocked") return;

    let cancelled = false;
    let inFlight = false;
    const requester = new InExtensionMessageRequester();
    const sendAutoLockMonitorMsg = async () => {
      if (cancelled || inFlight || keyRingStore.status !== "unlocked") return;
      inFlight = true;
      try {
        await requester.sendMessage(
          BACKGROUND_PORT,
          new StartAutoLockMonitoringMsg()
        );
      } catch {
        // Lock, background reload, and view teardown can race the heartbeat.
      } finally {
        inFlight = false;
      }
    };

    void sendAutoLockMonitorMsg();
    const autoLockInterval = setInterval(sendAutoLockMonitorMsg, 10000);
    return () => {
      cancelled = true;
      clearInterval(autoLockInterval);
    };
  }, [keyRingStore, keyRingStore.status]);
};
