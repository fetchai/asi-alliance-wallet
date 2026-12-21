import { APP_PORT, Env, MessageSender } from "@keplr-wallet/router";
import { RNMessageRequesterInternalToUI } from "./requester";

export class RNEnv {
  static readonly produceEnv = (sender: MessageSender): Env => {
    const isInternalMsg = RNEnv.checkIsInternalMessage(sender);

    return {
      isInternalMsg,
      sender,
      requestInteraction: async (_, msg) => {
        // The mobile UI and background share a process, so interaction
        // messages go directly to the UI router.
        return await new RNMessageRequesterInternalToUI().sendMessage(
          APP_PORT,
          msg
        );
      },
    };
  };

  protected static readonly checkIsInternalMessage = (
    sender: MessageSender
  ): boolean => {
    return (
      sender.id === "react-native" && sender.url === "react-native://internal"
    );
  };
}
