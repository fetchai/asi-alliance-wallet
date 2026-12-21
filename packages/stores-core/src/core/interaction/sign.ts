import { InteractionStore } from "./interaction";
import { computed, makeObservable } from "mobx";
import { SignDocWrapper } from "@keplr-wallet/cosmos";
import { KeplrSignOptions, StdSignDoc } from "@keplr-wallet/types";
import { InteractionWaitingData, PlainObject } from "@keplr-wallet/background";

export type SignInteractionData =
  | {
      origin: string;
      chainId: string;
      mode: "amino";
      signer: string;
      pubKey: Uint8Array;
      signDoc: StdSignDoc;
      signOptions: KeplrSignOptions & {
        isADR36WithString?: boolean;
        forceTopUp?: boolean;
      };
      keyType: string;
      // Vault id of the key background confirmed for this request. The sign UI
      // binds the owner check to this identity instead of whatever wallet
      // happens to be selected when the window hydrates.
      keyId: string;
      keyInsensitive: PlainObject;

      eip712?: {
        types: Record<string, { name: string; type: string }[] | undefined>;
        domain: Record<string, any>;
        primaryType: string;
      };
    }
  | {
      origin: string;
      chainId: string;
      mode: "direct";
      signer: string;
      pubKey: Uint8Array;
      signDocBytes: Uint8Array;
      isDirectAux?: boolean;
      signOptions: KeplrSignOptions & {
        forceTopUp?: boolean;
      };
      keyType: string;
      keyId: string;
      keyInsensitive: PlainObject;
    };

export class SignInteractionStore {
  constructor(protected readonly interactionStore: InteractionStore) {
    makeObservable(this);
  }

  get waitingRequest() {
    return this.interactionStore.getAllData<SignInteractionData>(
      "request-sign-cosmos"
    )[0];
  }

  /** True once the first background interaction snapshot has been loaded. */
  get isInitialized(): boolean {
    return this.interactionStore.isInitialized;
  }

  @computed
  get waitingDatas(): Omit<
    InteractionWaitingData<
      SignInteractionData & { signDocWrapper: SignDocWrapper }
    >,
    "uri" | "tabId" | "windowId"
  >[] {
    return this.interactionStore
      .getAllData<SignInteractionData>("request-sign-cosmos")
      .map((data) => {
        const wrapper =
          data.data.mode === "amino"
            ? SignDocWrapper.fromAminoSignDoc(data.data.signDoc)
            : data.data.isDirectAux
            ? SignDocWrapper.fromDirectAuxSignDocBytes(data.data.signDocBytes)
            : SignDocWrapper.fromDirectSignDocBytes(data.data.signDocBytes);

        return {
          id: data.id,
          type: data.type,
          isInternal: data.isInternal,
          data: {
            ...data.data,
            signDocWrapper: wrapper,
          },
        };
      });
  }

  @computed
  get waitingData():
    | Omit<
        InteractionWaitingData<
          SignInteractionData & { signDocWrapper: SignDocWrapper }
        >,
        "uri" | "tabId" | "windowId"
      >
    | undefined {
    const datas = this.waitingDatas;

    if (datas.length === 0) {
      return undefined;
    }

    const data = datas[0];
    const wrapper =
      data.data.mode === "amino"
        ? SignDocWrapper.fromAminoSignDoc(data.data.signDoc)
        : data.data.isDirectAux
        ? SignDocWrapper.fromDirectAuxSignDocBytes(data.data.signDocBytes)
        : SignDocWrapper.fromDirectSignDocBytes(data.data.signDocBytes);

    return {
      id: data.id,
      type: data.type,
      isInternal: data.isInternal,
      data: {
        ...data.data,
        signDocWrapper: wrapper,
      },
    };
  }

  async approveWithProceedNext(
    id: string,
    newSignDocWrapper: SignDocWrapper,
    signature: Uint8Array | undefined,
    afterFn: (proceedNext: boolean) => void | Promise<void>,
    options: {
      preDelay?: number;
      validate?: () => void;
    } = {}
  ) {
    const original = this.waitingData;
    if (!original || original.id !== id)
      throw new Error("interaction_replaced");
    const chainId = original.data.chainId;
    if (
      !newSignDocWrapper.isADR36SignDoc &&
      newSignDocWrapper.chainId !== chainId
    )
      throw new Error("chain_changed");
    if (options.preDelay && options.preDelay > 0)
      await new Promise((resolve) => setTimeout(resolve, options.preDelay));
    options.validate?.();
    if (
      this.waitingData?.id !== id ||
      this.waitingData.data.chainId !== chainId
    )
      throw new Error("interaction_replaced");
    const res = (() => {
      if (newSignDocWrapper.mode === "amino") {
        return {
          newSignDoc: newSignDocWrapper.aminoSignDoc,
        };
      }
      return {
        newSignDocBytes: newSignDocWrapper.protoSignDoc.toBytes(),
      };
    })();

    await this.interactionStore.approveWithProceedNextV2(
      id,
      {
        ...res,
        signature,
      },
      afterFn,
      { ...options, preDelay: undefined }
    );
  }

  async rejectWithProceedNext(
    id: string,
    afterFn: (proceedNext: boolean) => void | Promise<void>
  ) {
    if (this.waitingData?.id !== id) throw new Error("interaction_replaced");
    await this.interactionStore.rejectWithProceedNext(id, afterFn);
  }

  async rejectAll() {
    await this.interactionStore.rejectAll("request-sign-cosmos");
  }

  isObsoleteInteraction(id: string | undefined): boolean {
    return this.interactionStore.isObsoleteInteraction(id);
  }

  isObsoleteInteractionApproved(id: string | undefined): boolean {
    return this.interactionStore.isObsoleteInteractionApproved(id);
  }
}
