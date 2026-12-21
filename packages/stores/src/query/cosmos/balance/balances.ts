import { BankExtension, setupBankExtension } from "@cosmjs/stargate";
import { DenomHelper } from "@keplr-wallet/common";
import { CoinPretty, Int } from "@keplr-wallet/unit";
import { computed, makeObservable, override } from "mobx";
import {
  QueryResponse,
  StoreUtils,
  ObservableQueryTendermint,
  QuerySharedContext,
} from "../../../common";
import { BalanceRegistry, ObservableQueryBalanceInner } from "../../balances";
import { Balances } from "./types";
import { ChainGetter } from "../../../chain";

export class ObservableQueryBalanceNative extends ObservableQueryBalanceInner {
  constructor(
    sharedContext: QuerySharedContext,
    chainId: string,
    chainGetter: ChainGetter,
    denomHelper: DenomHelper,
    protected readonly nativeBalances: ObservableQueryCosmosBalances
  ) {
    super(
      sharedContext,
      chainId,
      chainGetter,
      // No need to set the url
      "",
      denomHelper
    );

    makeObservable(this);
  }

  protected override canFetch(): boolean {
    return false;
  }

  override get isFetching(): boolean {
    return this.nativeBalances.isFetching;
  }

  override get error() {
    return this.nativeBalances.error;
  }

  override get response() {
    return this.nativeBalances.response;
  }

  @override
  override *fetch() {
    yield this.nativeBalances.fetch();
  }

  @computed
  get balance(): CoinPretty {
    const currency = this.currency;

    if (!this.nativeBalances.response) {
      return new CoinPretty(currency, new Int(0)).ready(false);
    }

    return StoreUtils.getBalanceFromCurrency(
      currency,
      this.nativeBalances?.response?.data?.balances || []
    );
  }
}

export class ObservableQueryCosmosBalances extends ObservableQueryTendermint<Balances> {
  protected bech32Address: string;
  protected duplicatedFetchCheck: boolean = false;
  protected readonly chainGetter: ChainGetter;
  protected readonly chainId: string;

  constructor(
    sharedContext: QuerySharedContext,
    chainId: string,
    chainGetter: ChainGetter,
    bech32Address: string
  ) {
    const chainInfo = chainGetter.getChain(chainId);
    super(
      sharedContext,
      chainInfo.rpc,
      async (queryClient) => {
        const client = queryClient as unknown as BankExtension;
        const result = await client.bank.allBalances(bech32Address);
        return { balances: result };
      },
      setupBankExtension,
      `/cosmos/bank/v1beta1/balances/${bech32Address}?pagination.limit=1000`
    );
    makeObservable(this);
    this.chainId = chainId;
    this.bech32Address = bech32Address;
    this.chainGetter = chainGetter;
  }

  protected override canFetch(): boolean {
    if (this.chainGetter.getChain(this.chainId).features?.includes("cardano"))
      return false;
    /* If bech32 address is empty, it will always fail, so don't need to fetch it.
    also avoid fetching the endpoint for evm networks*/
    const chainInfo = this.chainGetter.getChain(this.chainId);
    const isEvm =
      Boolean(
        chainInfo.features?.includes("eth-key-sign") &&
          chainInfo.features?.includes("eth-address-gen") &&
          chainInfo.evm
      ) ?? false;
    return this.bech32Address.length > 0 && !isEvm;
  }

  @override
  override *fetch() {
    if (!this.duplicatedFetchCheck) {
      // Because the native "bank" module's balance shares the querying result,
      // it is inefficient to fetching duplicately in the same loop.
      // So, if the fetching requests are in the same tick, this prevent to refetch the result and use the prior fetching.
      this.duplicatedFetchCheck = true;
      setTimeout(() => {
        this.duplicatedFetchCheck = false;
      }, 1);

      yield super.fetch();
    }
  }

  protected override setResponse(response: Readonly<QueryResponse<Balances>>) {
    super.setResponse(response);

    const chainInfo = this.chainGetter.getChain(this.chainId);
    // 반환된 response 안의 denom을 등록하도록 시도한다.
    // 어차피 이미 등록되어 있으면 밑의 메소드가 아무 행동도 안하기 때문에 괜찮다.
    // computed를 줄이기 위해서 배열로 한번에 설정하는게 낫다.
    const denoms = response?.data?.balances?.map((coin) => coin.denom) || [];
    chainInfo.addUnknownDenoms(...denoms);
  }
}

export class ObservableQueryCosmosBalanceRegistry implements BalanceRegistry {
  protected nativeBalances: Map<string, ObservableQueryCosmosBalances> =
    new Map();

  constructor(protected readonly sharedContext: QuerySharedContext) {}

  getBalanceImpl(
    chainId: string,
    chainGetter: ChainGetter,
    bech32Address: string,
    minimalDenom: string
  ) {
    const denomHelper = new DenomHelper(minimalDenom);
    const chainInfo = chainGetter.getChain(chainId);
    const isEvm =
      Boolean(
        chainInfo.features?.includes("eth-key-sign") &&
          chainInfo.features?.includes("eth-address-gen") &&
          chainInfo.evm
      ) ?? false;

    if (denomHelper.type !== "native" || isEvm) {
      return;
    }

    const key = `${chainId}/${bech32Address}`;

    if (!this.nativeBalances.has(key)) {
      this.nativeBalances.set(
        key,
        new ObservableQueryCosmosBalances(
          this.sharedContext,
          chainId,
          chainGetter,
          bech32Address
        )
      );
    }

    return new ObservableQueryBalanceNative(
      this.sharedContext,
      chainId,
      chainGetter,
      denomHelper,
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      this.nativeBalances.get(key)!
    );
  }
}
