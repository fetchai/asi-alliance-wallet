import { autorun } from "mobx";
import { MemoryKVStore } from "@keplr-wallet/common";
import { ChainStore } from "../../chain/base";
import { QuerySharedContext } from "../../common";
import { ObservableQueryAccountInner } from "./account";
import { ObservableQueryAuthZGranterInner } from "./authz";
import { ObservableQueryCosmosBalances } from "./balance/balances";
import { ObservableChainQuerySpendableBalances } from "./balance/spendable";
import { ObservableQueryProposal } from "./governance/proposal";
import { ObservableQueryProposalVoteInner } from "./governance/vote";
import { ObservableQueryDelegationsInner } from "./staking/delegations";
import { ObservableQueryRewardsInner } from "./staking/rewards";
import { ObservableQueryUnbondingDelegationsInner } from "./staking/unbonding-delegations";
import { ObservableQueryRPCStatus } from "./status";
const factories = [
  [
    "account",
    (c: any, id: string, g: any) =>
      new ObservableQueryAccountInner(c, id, g, "test1public"),
  ],
  [
    "native",
    (c: any, id: string, g: any) =>
      new ObservableQueryCosmosBalances(c, id, g, "test1public"),
  ],
  [
    "spendable",
    (c: any, id: string, g: any) =>
      new ObservableChainQuerySpendableBalances(c, id, g, "test1public"),
  ],
  [
    "delegations",
    (c: any, id: string, g: any) =>
      new ObservableQueryDelegationsInner(c, id, g, "test1public"),
  ],
  [
    "rewards",
    (c: any, id: string, g: any) =>
      new ObservableQueryRewardsInner(c, id, g, "test1public"),
  ],
  [
    "unbonding",
    (c: any, id: string, g: any) =>
      new ObservableQueryUnbondingDelegationsInner(c, id, g, "test1public"),
  ],
  [
    "proposal",
    (c: any, id: string, g: any) =>
      new ObservableQueryProposal(
        c,
        id,
        g,
        { proposal_id: "1", status: "PROPOSAL_STATUS_VOTING_PERIOD" } as any,
        undefined as any
      ),
  ],
  [
    "vote",
    (c: any, id: string, g: any) =>
      new ObservableQueryProposalVoteInner(c, id, g, "1", "test1public"),
  ],
  [
    "status",
    (c: any, id: string, g: any) => new ObservableQueryRPCStatus(c, id, g),
  ],
  [
    "authz",
    (c: any, id: string, g: any) =>
      new ObservableQueryAuthZGranterInner(c, id, g, "test1public"),
  ],
] as const;
const chain = (id: string, features: string[], evm?: any) => ({
  chainId: id,
  chainName: id,
  cosmos: {
    chainId: id,
    chainName: id,
    rpc: "https://rpc.invalid",
    rest: "https://rest.invalid",
    bip44: { coinType: 118 },
    bech32Config: {
      bech32PrefixAccAddr: "test",
      bech32PrefixAccPub: "testpub",
      bech32PrefixValAddr: "testvaloper",
      bech32PrefixValPub: "testvaloperpub",
      bech32PrefixConsAddr: "testvalcons",
      bech32PrefixConsPub: "testvalconspub",
    },
    stakeCurrency: {
      coinDenom: "STAKE",
      coinMinimalDenom: "ustake",
      coinDecimals: 6,
    },
    currencies: [],
    feeCurrencies: [],
    features,
    evm,
  },
});
it.each(factories)(
  "direct %s rejects registered Cardano before network and retains Cosmos/Ethermint/pure EVM behavior",
  async (name, make) => {
    for (const family of ["cardano", "cosmos", "ethermint", "evm"]) {
      const features =
        family === "cardano"
          ? ["cardano"]
          : family === "evm"
          ? ["eth-key-sign", "eth-address-gen"]
          : family === "ethermint"
          ? ["eth-key-sign"]
          : [];
      const id = family === "cardano" ? "cardano-preview" : "chain-1";
      const getter = new ChainStore([
        chain(
          id,
          features,
          family === "evm"
            ? { chainId: 1, rpc: "https://evm.invalid" }
            : undefined
        ),
      ]);
      const context = new QuerySharedContext(
        new MemoryKVStore("direct-" + name + family),
        { responseDebounceMs: 0 }
      );
      const query = make(context, id, getter);
      // Transparent query instance: only the final I/O method is substituted.
      const network = jest
        .spyOn(query as any, "fetchResponse")
        .mockResolvedValue({ data: {}, headers: {} });
      const stop = autorun(() => {
        void query.response;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await query.fetch();
      const expected =
        family !== "cardano" &&
        (family !== "evm" || name === "status" || name === "authz");
      expect(network.mock.calls.length > 0).toBe(expected);
      stop();
      network.mockRestore();
    }
  }
);
