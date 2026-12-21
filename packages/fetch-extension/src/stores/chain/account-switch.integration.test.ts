import {
  AccountSwitchStore,
  AccountSwitchInteraction,
  InteractionStore,
  KeyRingStore,
} from "@keplr-wallet/stores-core";
import { ChainStore } from "./index";
import { DeferInitialQueryController } from "@keplr-wallet/stores";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { MessageRequester, Router } from "@keplr-wallet/router";
import {
  AccountSwitchCompletion,
  KeyInfo,
  DecideAccountSwitchMsg,
} from "@keplr-wallet/background";
import { runInAction } from "mobx";
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const request = (id: string): AccountSwitchInteraction => ({
  id,
  type: "switch-account-msg",
  isInternal: false,
  tabId: 1,
  windowId: 1,
  uri: "/switch-account-by-address",
  data: {
    operationId: "operation-" + id,
    origin: "https://dapp.invalid",
    address: "cosmos1target",
    chainId: "cosmoshub-4",
    networkRevision: 7,
    targetVaultId: "B",
    targetAccount: 0,
  },
});
const receipt = (r: AccountSwitchInteraction): AccountSwitchCompletion => ({
  operationId: r.data.operationId,
  interactionId: r.id,
  outcome: "committed",
  targetVaultId: "B",
  chainId: r.data.chainId,
  networkRevision: r.data.networkRevision,
});
async function fixture() {
  let selected = "A",
    offline = false;
  let decide: (
    msg: DecideAccountSwitchMsg
  ) => Promise<AccountSwitchCompletion> = async (msg) =>
    receipt(request(msg.interactionId));
  const info = (id: string): KeyInfo => ({
    id,
    name: id,
    type: "mnemonic",
    isSelected: selected === id,
    insensitive: {},
  });
  const currency = {
    coinDenom: "ATOM",
    coinMinimalDenom: "uatom",
    coinDecimals: 6,
  };
  const chain = {
    chainId: "cosmoshub-4",
    chainName: "Cosmos",
    rpc: "https://rpc.invalid",
    rest: "https://rest.invalid",
    bip44: { coinType: 118 },
    bech32Config: Bech32Address.defaultBech32Config("cosmos"),
    currencies: [currency],
    stakeCurrency: currency,
    feeCurrencies: [currency],
  };
  const sendMessage = jest.fn(async (_port: string, msg: any): Promise<any> => {
    switch (msg.type()) {
      case "get-keyring-status":
        return {
          status: "unlocked",
          keyInfos: [info("A"), info("B")],
          needMigration: false,
          isMigrating: false,
        };
      case "GetInteractionWaitingDataArrayMsg":
        return [];
      case "get-account-switch-state":
        return { active: true };
      case "decide-account-switch":
        return decide(msg);
      case "get-network-projection":
        if (offline) throw new Error("offline");
        return {
          selection: { chainId: chain.chainId, revision: 7 },
          configGeneration: 0,
          chainInfos: [chain],
          modularChainInfos: [
            {
              chainId: chain.chainId,
              chainName: chain.chainName,
              cosmos: chain,
            },
          ],
        };
      case "get-enabled-chain-identifiers":
        return ["cosmoshub"];
      case "revalidate-token-scans":
      case "get-token-scans":
        return {
          vaultId: msg.vaultId,
          tokenScans: [],
          tokenScansWithoutDismissed: [],
        };
      case "TryUpdateEnabledChainInfosMsg":
        return false;
      default:
        throw new Error("Unexpected transport: " + msg.type());
    }
  });
  const requester = { sendMessage } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  const chains = new ChainStore(
    new MemoryKVStore("switch-store-test"),
    [chain],
    requester,
    keyring,
    false,
    new DeferInitialQueryController()
  );
  await chains.waitUntilInitialized();
  const interactions = new InteractionStore(
    { registerMessage: jest.fn(), addHandler: jest.fn() } as unknown as Router,
    requester
  );
  await tick();
  const notifyCommitted = jest.fn();
  const store = new AccountSwitchStore(interactions, requester, {
    notifyCommitted,
    refresh: async () => {
      await keyring.refreshKeyRingStatus();
    },
    syncNetwork: () => chains.syncNetworkProjection(),
    matches: (ack) =>
      keyring.selectedKeyInfo?.id === ack.targetVaultId &&
      chains.current.chainId === ack.chainId &&
      chains.acceptedRevision === ack.networkRevision &&
      chains.projectionReady,
  });
  return {
    store,
    notifyCommitted,
    keyring,
    chains,
    interactions,
    sendMessage,
    setSelected: (id: string) => {
      selected = id;
    },
    setOffline: (value: boolean) => {
      offline = value;
    },
    setDecide: (fn: typeof decide) => {
      decide = fn;
    },
  };
}

test("captured A decision never rereads newly first B; real wallet/network projection precedes success", async () => {
  const f = await fixture();
  const a = request("A"),
    b = request("B");
  runInAction(() => {
    f.interactions.data = [b];
  });
  let resolve!: (value: AccountSwitchCompletion) => void;
  f.setDecide(
    () =>
      new Promise((yes) => {
        resolve = yes;
      })
  );
  const operation = f.store.approve(a);
  expect(f.store.isLoading).toBe(true);
  expect(f.keyring.selectedKeyInfo?.id).toBe("A");
  await expect(f.store.approve(b)).rejects.toThrow("already pending");
  f.setSelected("B");
  resolve(receipt(a));
  await expect(operation).resolves.toMatchObject({
    interactionId: "A",
    projection: "applied",
  });
  expect(f.keyring.selectedKeyInfo?.id).toBe("B");
  expect(
    f.sendMessage.mock.calls.find(
      ([, msg]) => msg instanceof DecideAccountSwitchMsg
    )?.[1]
  ).toMatchObject({ interactionId: "A", operationId: "operation-A" });
  expect(
    f.sendMessage.mock.calls.some(
      ([, msg]) => msg.type() === "approve-interaction"
    )
  ).toBe(false);
  f.chains.dispose();
});

test("committed network refresh failure remains pending; retry reconciles without second selection", async () => {
  const f = await fixture();
  const a = request("A");
  f.setSelected("B");
  f.setOffline(true);
  const result = await f.store.approve(a);
  expect(result.projection).toBe("pending");
  expect(f.keyring.selectedKeyInfo?.id).toBe("B");
  f.setOffline(false);
  await expect(f.store.reconcile(result)).resolves.toMatchObject({
    projection: "applied",
  });
  expect(
    f.sendMessage.mock.calls.filter(
      ([, msg]) => msg instanceof DecideAccountSwitchMsg
    )
  ).toHaveLength(1);
  f.chains.dispose();
});

test("wrong completion or newer manual wallet cannot produce successful navigation", async () => {
  const f = await fixture();
  const a = request("A");
  f.setDecide(async () => ({ ...receipt(a), operationId: "other" }));
  await expect(f.store.approve(a)).rejects.toThrow("mismatch");
  f.setDecide(async () => receipt(a));
  await expect(f.store.approve(a)).resolves.toMatchObject({
    projection: "pending",
  });
  expect(f.keyring.selectedKeyInfo?.id).toBe("A");
  f.chains.dispose();
});

test("committed hint precedes a failed local refresh; retries do not send second decision or hint", async () => {
  const f = await fixture();
  const a = request("A");
  f.setSelected("B");
  const refresh = jest
    .spyOn(f.keyring, "refreshKeyRingStatus")
    .mockImplementationOnce(() => {
      throw new Error("local projection unavailable");
    });
  const result = await f.store.approve(a);
  expect(result.projection).toBe("pending");
  expect(f.notifyCommitted).toHaveBeenCalledTimes(1);
  refresh.mockRestore();
  await f.store.reconcile(result);
  expect(f.notifyCommitted).toHaveBeenCalledTimes(1);
  expect(
    f.sendMessage.mock.calls.filter(
      ([, msg]) => msg instanceof DecideAccountSwitchMsg
    )
  ).toHaveLength(1);
  f.chains.dispose();
});

test("rejected or failed decision never emits a committed hint", async () => {
  const f = await fixture();
  const a = request("A");
  f.setDecide(async () => ({ ...receipt(a), outcome: "rejected" }));
  await expect(f.store.approve(a)).rejects.toThrow("mismatch");
  f.setDecide(async () => {
    throw new Error("precommit failed");
  });
  await expect(f.store.approve(a)).rejects.toThrow("precommit failed");
  expect(f.notifyCommitted).not.toHaveBeenCalled();
  f.chains.dispose();
});
