import { InteractionStore } from "./interaction";
import {
  AccountSwitchCompletion,
  AccountSwitchRequest,
  DecideAccountSwitchMsg,
  GetAccountSwitchStateMsg,
  InteractionWaitingData,
  SwitchAccountMsg,
} from "@keplr-wallet/background";
import { BACKGROUND_PORT, MessageRequester } from "@keplr-wallet/router";
import { makeObservable, observable, runInAction } from "mobx";

export type AccountSwitchInteraction =
  InteractionWaitingData<AccountSwitchRequest>;
export type AccountSwitchResult = AccountSwitchCompletion & {
  projection: "applied" | "pending";
};
export interface AccountSwitchProjection {
  notifyCommitted?(): void;
  refresh(): Promise<void>;
  syncNetwork(): Promise<"applied" | "retry-scheduled">;
  matches(receipt: AccountSwitchCompletion): boolean;
}

/** Display/ACK consumer. Identity and compensation remain background-owned. */
export class AccountSwitchStore {
  @observable protected _isLoading = false;
  constructor(
    protected readonly interactionStore: InteractionStore,
    private readonly requester: MessageRequester,
    private readonly projection: AccountSwitchProjection
  ) {
    makeObservable(this);
  }

  get waitingSuggestedAccount(): AccountSwitchInteraction | undefined {
    return this.interactionStore.getAllData<AccountSwitchRequest>(
      SwitchAccountMsg.type()
    )[0];
  }

  async isActive(request: AccountSwitchInteraction): Promise<boolean> {
    const state = await this.requester.sendMessage(
      BACKGROUND_PORT,
      new GetAccountSwitchStateMsg(request.id, request.data.operationId)
    );
    if (!state.active) this.interactionStore.onInteractionDataReceived();
    return state.active;
  }

  async reconcile(
    receipt: AccountSwitchCompletion
  ): Promise<AccountSwitchResult> {
    try {
      await this.projection.refresh();
      const network = await this.projection.syncNetwork();
      return {
        ...receipt,
        projection:
          network === "applied" && this.projection.matches(receipt)
            ? "applied"
            : "pending",
      };
    } catch {
      // A committed command is never converted to a failed switch or rollback.
      return { ...receipt, projection: "pending" };
    }
  }

  async approve(
    request: AccountSwitchInteraction
  ): Promise<AccountSwitchResult> {
    if (this._isLoading)
      throw new Error("Account switch decision already pending");
    runInAction(() => {
      this._isLoading = true;
    });
    try {
      const receipt = await this.requester.sendMessage(
        BACKGROUND_PORT,
        new DecideAccountSwitchMsg(request.id, request.data.operationId, true)
      );
      if (
        receipt.operationId !== request.data.operationId ||
        receipt.interactionId !== request.id ||
        receipt.targetVaultId !== request.data.targetVaultId ||
        receipt.chainId !== request.data.chainId ||
        receipt.networkRevision !== request.data.networkRevision ||
        (receipt.outcome !== "committed" &&
          receipt.outcome !== "committed-needs-refresh")
      )
        throw new Error("Account switch completion mismatch");
      // Receipt is authoritative even if this view cannot refresh. Sibling
      // views pull current authority through the existing identity hint seam.
      try {
        this.projection.notifyCommitted?.();
      } catch {
        console.warn("Committed wallet notification unavailable");
      }
      return await this.reconcile(receipt);
    } finally {
      this.interactionStore.onInteractionDataReceived();
      runInAction(() => {
        this._isLoading = false;
      });
    }
  }

  async reject(request: AccountSwitchInteraction): Promise<void> {
    await this.requester.sendMessage(
      BACKGROUND_PORT,
      new DecideAccountSwitchMsg(request.id, request.data.operationId, false)
    );
    this.interactionStore.onInteractionDataReceived();
  }

  get isLoading(): boolean {
    return this._isLoading;
  }
}
