import { InteractionStore } from "../interaction";
import { SwitchNetworkByChainIdMsg } from "@keplr-wallet/background";
import { flow, makeObservable, observable } from "mobx";

export class ChainSwitchStore {
  @observable
  protected _isLoading: boolean = false;

  constructor(protected readonly interactionStore: InteractionStore) {
    makeObservable(this);
  }

  get waitingSuggestedChainId() {
    const datas = this.interactionStore.getAllData<{
      chainId: string;
      origin: string;
    }>(SwitchNetworkByChainIdMsg.type());

    if (datas.length > 0) {
      return datas[0];
    }
  }

  @flow
  *approve(
    id: string,
    chainId: string,
    afterFn: (proceedNext: boolean) => void | Promise<void>
  ) {
    this._isLoading = true;
    try {
      yield this.interactionStore.approveWithProceedNextV2(
        id,
        chainId,
        afterFn,
        {
          requireCompletion: true,
        }
      );
    } finally {
      this._isLoading = false;
    }
  }

  proceedAfterApprovalFailure(): boolean {
    return this.interactionStore.proceedToNextInteraction();
  }

  @flow
  *reject() {
    this._isLoading = true;

    try {
      const data = this.waitingSuggestedChainId;
      if (data) {
        yield this.interactionStore.reject(data.type, data.id);
      }
    } finally {
      this._isLoading = false;
    }
  }

  @flow
  *rejectAll() {
    this._isLoading = true;
    try {
      yield this.interactionStore.rejectAll(SwitchNetworkByChainIdMsg.type());
    } finally {
      this._isLoading = false;
    }
  }

  get isLoading(): boolean {
    return this._isLoading;
  }
}
