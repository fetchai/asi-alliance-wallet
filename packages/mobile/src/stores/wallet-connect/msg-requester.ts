import EventEmitter from "eventemitter3";
import { RNMessageRequesterBase } from "../../router/requester";

export class WCMessageRequester extends RNMessageRequesterBase {
  constructor(eventEmitter: EventEmitter, sessionId: string) {
    super(eventEmitter, () => {
      const url = WCMessageRequester.getVirtualSessionURL(sessionId);
      return { url, origin: url };
    });
  }

  static getVirtualSessionURL = (sessionId: string): string => {
    return `https://keplr_wc_virtual.${sessionId}`;
  };

  static isVirtualSessionURL = (url: string): boolean => {
    return url.startsWith("https://keplr_wc_virtual.");
  };

  static getSessionIdFromVirtualURL = (url: string): string => {
    if (!WCMessageRequester.isVirtualSessionURL(url)) {
      throw new Error("URL is not for wallet connect");
    }

    return url.replace("https://keplr_wc_virtual.", "").replace("/", "");
  };
}
