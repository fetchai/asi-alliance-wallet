import {
  EnvProducer,
  EthereumProviderRpcError,
  KeplrError as WalletError,
  MessageSender,
  Result,
  Router,
} from "@keplr-wallet/router";

import EventEmitter from "eventemitter3";

export class RNRouterBase extends Router {
  constructor(
    protected override readonly envProducer: EnvProducer,
    protected readonly eventEmitter: EventEmitter
  ) {
    super(envProducer);
  }

  public override async listen(
    port: string,
    initFn?: () => Promise<void>
  ): Promise<void> {
    if (!initFn) {
      return super.listen(port);
    }

    // The shared Router waits on a resolve-only promise. Use the actual
    // initialization promise here so queued native requests also see failure.
    this.port = port;
    this._isInitialized = false;
    this._initWaiter = Promise.resolve().then(initFn);
    this.attachHandler();
    await this._initWaiter;
    this._isInitialized = true;
  }

  protected attachHandler(): void {
    this.eventEmitter.addListener("message", this.onMessage);
  }

  protected detachHandler(): void {
    this.eventEmitter.removeListener("message", this.onMessage);
  }

  protected onMessage = async (params: {
    message: any;
    sender: MessageSender & {
      resolver: (result: Result) => void;
    };
  }): Promise<void> => {
    const { message, sender } = params;
    if (message.port !== this.port) {
      return;
    }

    try {
      const result = await this.handleMessage(message, sender);
      sender.resolver({
        return: result,
      });
      return;
    } catch (e) {
      console.log(
        `Failed to process msg ${message.type}: ${e?.message || e?.toString()}`
      );
      if (e instanceof WalletError) {
        sender.resolver({
          error: {
            code: e.code,
            module: e.module,
            message: e.message || e.toString(),
          },
        });
      } else if (e instanceof EthereumProviderRpcError) {
        sender.resolver({
          error: { code: e.code, message: e.message, data: e.data },
        });
      } else if (e) {
        sender.resolver({
          error: e.message || e.toString(),
        });
      } else {
        sender.resolver({
          error: "Unknown error, and error is null",
        });
      }
    }
  };
}

export class RNRouterBackground extends RNRouterBase {
  public static readonly EventEmitter: EventEmitter = new EventEmitter();

  constructor(protected override readonly envProducer: EnvProducer) {
    super(envProducer, RNRouterBackground.EventEmitter);
  }
}

export class RNRouterUI extends RNRouterBase {
  public static readonly EventEmitter: EventEmitter = new EventEmitter();

  constructor(protected override readonly envProducer: EnvProducer) {
    super(envProducer, RNRouterUI.EventEmitter);
  }
}
