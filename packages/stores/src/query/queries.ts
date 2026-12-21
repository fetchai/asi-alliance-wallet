import { makeObservable, observable, runInAction } from "mobx";
import { DeepReadonly, UnionToIntersection } from "utility-types";
import { ObservableQueryBalances } from "./balances";
import {
  IObject,
  mergeStores,
  ChainedFunctionifyTuple,
  QuerySharedContext,
} from "../common";
import { ChainGetter } from "../chain";
import {
  KVStore,
  MultiGet,
  resolveRegisteredChainFamily,
} from "@keplr-wallet/common";
import { ObservableSimpleQuery } from "./simple";

export interface QueriesSetBase {
  readonly queryBalances: DeepReadonly<ObservableQueryBalances>;
}

/** ChainGetter permits revision aliases; classify the actual registered full ID. */
export function assertChainSupportsQueries(
  chainId: string,
  chainGetter: ChainGetter
): void {
  const registered = chainGetter.getModularChain(chainId);
  const family = resolveRegisteredChainFamily(registered.chainId, [registered]);
  if (!family || family.family === "cardano") {
    throw new Error(`Cosmos queries unavailable for chain: ${chainId}`);
  }
}

export const createQueriesSetBase = (
  sharedContext: QuerySharedContext,
  chainId: string,
  chainGetter: ChainGetter
): QueriesSetBase => {
  assertChainSupportsQueries(chainId, chainGetter);
  return {
    queryBalances: new ObservableQueryBalances(
      sharedContext,
      chainId,
      chainGetter
    ),
  };
};

// eslint-disable-next-line @typescript-eslint/ban-types
export interface IQueriesStore<T extends IObject = {}> {
  get(chainId: string): DeepReadonly<QueriesSetBase & T>;

  simpleQuery: ObservableSimpleQuery;
}

export class QueriesStore<Injects extends Array<IObject>> {
  @observable.shallow
  protected queriesMap: Map<
    string,
    QueriesSetBase & UnionToIntersection<Injects[number]>
  > = new Map();

  protected readonly queriesCreators: ChainedFunctionifyTuple<
    QueriesSetBase,
    // kvStore: KVStore,
    // chainId: string,
    // chainGetter: ChainGetter
    [QuerySharedContext, string, ChainGetter],
    Injects
  >;

  public readonly sharedContext: QuerySharedContext;

  public readonly simpleQuery: ObservableSimpleQuery;

  constructor(
    protected readonly kvStore: KVStore | (KVStore & MultiGet),
    protected readonly chainGetter: ChainGetter,
    protected readonly options: {
      responseDebounceMs?: number;
    },
    ...queriesCreators: ChainedFunctionifyTuple<
      QueriesSetBase,
      // kvStore: KVStore,
      // chainId: string,
      // chainGetter: ChainGetter
      [QuerySharedContext, string, ChainGetter],
      Injects
    >
  ) {
    this.sharedContext = new QuerySharedContext(kvStore, {
      responseDebounceMs: this.options.responseDebounceMs ?? 0,
    });
    this.queriesCreators = queriesCreators;

    this.simpleQuery = new ObservableSimpleQuery(this.sharedContext);

    makeObservable(this);
  }

  get(
    chainId: string
  ): DeepReadonly<QueriesSetBase & UnionToIntersection<Injects[number]>> {
    assertChainSupportsQueries(chainId, this.chainGetter);
    if (!this.queriesMap.has(chainId)) {
      const queriesSetBase = createQueriesSetBase(
        this.sharedContext,
        chainId,
        this.chainGetter
      );
      runInAction(() => {
        const merged = mergeStores<
          QueriesSetBase,
          [QuerySharedContext, string, ChainGetter],
          Injects
        >(
          queriesSetBase,
          [this.sharedContext, chainId, this.chainGetter],
          ...this.queriesCreators
        );

        this.queriesMap.set(chainId, merged);
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return this.queriesMap.get(chainId)! as DeepReadonly<
      QueriesSetBase & UnionToIntersection<Injects[number]>
    >;
  }
}
