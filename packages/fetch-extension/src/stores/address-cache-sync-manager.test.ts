import { observable, runInAction } from "mobx";
import { KeyRingStore } from "@keplr-wallet/stores-core";
import {
  GetKeyRingStatusMsg,
  GetCosmosKeysForEachVaultSettledMsg,
  KeyInfo,
  VaultKeyResponses,
} from "@keplr-wallet/background";
import { MessageRequester } from "@keplr-wallet/router";
import { AddressCacheSyncManager } from "./address-cache-sync-manager";
const info = (id: string): KeyInfo => ({
  id,
  name: id,
  type: "mnemonic",
  isSelected: true,
  insensitive: {
    bip44Path: { account: 0 },
    cardano: { capability: "supported" },
  },
});
const rows = (id: string, address: string) =>
  [
    {
      vaultId: id,
      status: "fulfilled",
      value: { vaultId: id, bech32Address: address, ethereumHexAddress: "" },
    },
  ] as VaultKeyResponses;
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const managers: AddressCacheSyncManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((m) => m.dispose());
  jest.useRealTimers();
});
async function setup(
  load: (
    msg: GetCosmosKeysForEachVaultSettledMsg
  ) => Promise<VaultKeyResponses>,
  repair?: () => Promise<unknown>
) {
  let status = "unlocked",
    infos = [info("A")];
  const requester = {
    sendMessage: jest.fn(async (_port: string, msg: unknown) => {
      if (msg instanceof GetKeyRingStatusMsg)
        return {
          status,
          keyInfos: infos,
          needMigration: false,
          isMigrating: false,
        };
      if (msg instanceof GetCosmosKeysForEachVaultSettledMsg) return load(msg);
      throw Error("Unexpected message");
    }),
  } as MessageRequester;
  const keyring = new KeyRingStore({ dispatchEvent: jest.fn() }, requester);
  await keyring.waitUntilInitialized();
  const chain = observable({
    acceptedRevision: 1,
    current: { chainId: "cardano-preview", features: ["cardano"] },
  });
  const manager = new AddressCacheSyncManager(
    chain,
    keyring,
    requester,
    10,
    3,
    repair
  );
  managers.push(manager);
  return {
    manager,
    keyring,
    chain,
    requester,
    update: async (next: KeyInfo[], nextStatus = "unlocked") => {
      infos = next;
      status = nextStatus;
      await keyring.refreshKeyRingStatus();
      await flush();
    },
  };
}
test("actual KeyRingStore projection detects same-count replacement and rejects late previous-chain completion", async () => {
  let release!: (r: VaultKeyResponses) => void;
  let first = true;
  const f = await setup(async (msg) => {
    if (first) {
      first = false;
      return new Promise((r) => {
        release = r;
      });
    }
    return rows(msg.vaultIds[0], msg.chainId + msg.vaultIds[0]);
  });
  runInAction(() => {
    f.chain.current.chainId = "cardano-preprod";
  });
  await flush();
  expect(f.manager.rows["A"].address).toBe("cardano-preprodA");
  release(rows("A", "old-network"));
  await flush();
  expect(f.manager.rows["A"].address).toBe("cardano-preprodA");
  await f.update([info("B")]);
  expect(f.manager.rows["A"]).toBeUndefined();
  expect(f.manager.rows["B"].address).toBe("cardano-preprodB");
});
test("lock clears projection synchronously and fences pending completion; disposed observer stops", async () => {
  let release!: (r: VaultKeyResponses) => void;
  const f = await setup(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  await f.update([info("A")], "locked");
  expect(f.manager.rows).toEqual({});
  release(rows("A", "late"));
  await flush();
  expect(f.manager.rows).toEqual({});
  const count = (f.requester.sendMessage as jest.Mock).mock.calls.length;
  f.manager.dispose();
  runInAction(() => {
    f.chain.current.chainId = "cardano-preprod";
  });
  await flush();
  expect((f.requester.sendMessage as jest.Mock).mock.calls.length).toBe(count);
});
test("bounded automatic retry stops after3 attempts without dropping successful rows", async () => {
  jest.useFakeTimers();
  let calls = 0;
  const f = await setup(async () => {
    calls++;
    return [
      {
        status: "rejected",
        vaultId: "A",
        reason: { name: "Error", message: "offline" },
      },
    ];
  });
  await flush();
  for (let i = 0; i < 5; i++) {
    jest.advanceTimersByTime(20);
    await flush();
  }
  expect(calls).toBe(3);
  expect(f.manager.attempts).toBe(3);
  expect(f.manager.rows["A"].state).toBe("error");
  await f.manager.retry();
  expect(calls).toBe(3);
});
test("metadata rename changes presentation context; pending duplicate scheduling uses one request", async () => {
  let release!: (r: VaultKeyResponses) => void;
  const f = await setup(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  await f.manager.retry();
  expect(
    (f.requester.sendMessage as jest.Mock).mock.calls.filter(
      (c) => c[1] instanceof GetCosmosKeysForEachVaultSettledMsg
    )
  ).toHaveLength(1);
  release(rows("A", "address-A"));
  await flush();
  await f.update([{ ...info("A"), name: "Renamed" }]);
  expect(f.manager.rows["A"].state).toBe("loading");
  release(rows("A", "address-A"));
  await flush();
  expect(f.keyring.keyInfos[0].name).toBe("Renamed");
  expect(f.manager.rows["A"].state).toBe("ready");
});

test("root-owned repair observes network revision, stays detached from address reads and stops on dispose", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const repair = jest.fn(() => pending);
  const f = await setup(
    async (msg) => rows(msg.vaultIds[0], "current-address"),
    repair
  );
  await flush();
  expect(repair).toHaveBeenCalledTimes(1);
  expect(f.manager.rows["A"].address).toBe("current-address");
  await f.update([info("A")]);
  expect(repair).toHaveBeenCalledTimes(1);
  runInAction(() => {
    f.chain.acceptedRevision = 2;
  });
  await flush();
  expect(repair).toHaveBeenCalledTimes(2);
  f.manager.dispose();
  runInAction(() => {
    f.chain.acceptedRevision = 3;
  });
  release();
  await flush();
  expect(repair).toHaveBeenCalledTimes(2);
});

test("standalone EVM uses hex while Ethermint Cosmos uses bech32 regardless of feature flag", async () => {
  const both = [
    {
      status: "fulfilled",
      vaultId: "A",
      value: {
        vaultId: "A",
        bech32Address: "fetch1canonical",
        ethereumHexAddress: "0xcanonical",
      },
    },
  ] as VaultKeyResponses;
  const f = await setup(async () => both);
  runInAction(() => {
    Object.assign(f.chain.current, {
      chainId: "eip155:1",
      features: ["eth-key-sign", "eth-address-gen"],
      evm: { chainId: 1, rpc: "https://evm.invalid" },
    });
  });
  await flush();
  expect(f.manager.rows["A"].address).toBe("0xcanonical");
  runInAction(() => {
    Object.assign(f.chain.current, {
      chainId: "injective-1",
      features: ["evm"],
    });
  });
  await flush();
  expect(f.manager.rows["A"].address).toBe("fetch1canonical");
});

test("same-ID address-kind metadata change fences the delayed previous kind", async () => {
  let release!: (value: VaultKeyResponses) => void;
  let evmCalls = 0;
  const both = [
    {
      status: "fulfilled",
      vaultId: "A",
      value: {
        vaultId: "A",
        bech32Address: "fetch1current",
        ethereumHexAddress: "0xold",
      },
    },
  ] as VaultKeyResponses;
  const f = await setup(async (msg) =>
    msg.chainId === "eip155:1" && evmCalls++ === 0
      ? new Promise((resolve) => {
          release = resolve;
        })
      : both
  );
  runInAction(() => {
    Object.assign(f.chain.current, {
      chainId: "eip155:1",
      features: [],
      evm: { chainId: 1, rpc: "https://evm.invalid" },
    });
  });
  await flush();
  runInAction(() => {
    Object.assign(f.chain.current, { evm: undefined });
  });
  await flush();
  expect(f.manager.rows["A"].address).toBe("fetch1current");
  release(both);
  await flush();
  expect(f.manager.rows["A"].address).toBe("fetch1current");
});
