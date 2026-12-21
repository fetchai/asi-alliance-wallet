/**
 * Chain-scoped, vaultId-keyed "Your Wallets" address sync.
 *
 * Proves the identity/chain binding contract of
 * `src/components/new/addressbook-card/your-wallets-address-sync.ts`:
 * results are keyed by `vaultId` (never position/index), the read is the
 * internal `GetCosmosKeysForEachVaultSettledMsg(chainId, vaultIds)`
 * from the in-repo `@keplr-wallet/background` build, and a stale/late
 * response after a chain switch, a wallet add/delete or a consumer close can
 * never bind an address to the wrong owner or chain.
 */
import {
  makeYourWalletsAddressSnapshot,
  syncYourWalletsAddresses,
  YourWalletsAddressRows,
  YourWalletsAddressSnapshot,
} from "./your-wallets-address-sync";

// Harness necessity, mirroring keyring-root-wiring.test.ts: the mobile jest
// harness (react-native preset) cannot parse the ESM-only edges behind the
// `@keplr-wallet/background` root barrel, so the barrel is re-pointed at the
// the keyring-cosmos message classes + keyring types loaded from the
// in-repo build. The dispatched message class is asserted to BE the
// in-repo build class below.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual(
    "../../../../../background/build/keyring-cosmos/messages.js"
  ),
  ...jest.requireActual("../../../../../background/build/keyring/types.js"),
}));
// Same ESM-edge stubs as the other wiring suites (the keyring-cosmos
// message build imports `@keplr-wallet/cosmos`, which imports
// `@cosmjs/encoding`). No @cosmjs code path is exercised by these tests.
jest.mock("../../../../../../node_modules/@cosmjs/encoding", () => ({
  fromHex: (hex: string) => Buffer.from(hex, "hex"),
  toHex: (data: Uint8Array) => Buffer.from(data).toString("hex"),
  fromBase64: (base64: string) => Buffer.from(base64, "base64"),
  toBase64: (data: Uint8Array) => Buffer.from(data).toString("base64"),
  fromUtf8: (utf8: string) => Buffer.from(utf8, "utf8"),
  toUtf8: (data: Uint8Array) => Buffer.from(data).toString("utf8"),
  toAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  fromAscii: (ascii: string) => Buffer.from(ascii, "ascii"),
  toBech32: (prefix: string, _data: Uint8Array) => `${prefix}1stub`,
  fromBech32: (address: string) => ({
    prefix: address.split("1")[0],
    data: new Uint8Array(),
  }),
  Bech32: {
    encode: () => "stub",
    decode: () => ({ prefix: "", data: new Uint8Array() }),
  },
  JsonSerialized: {},
}));

import { KeyInfo } from "@keplr-wallet/background";
import {
  BACKGROUND_PORT,
  Message,
  MessageRequester,
} from "@keplr-wallet/router";

type FakeRow = {
  status: "fulfilled" | "rejected";
  vaultId: string;
  bech32Address?: string;
  cached?: { bech32Address: string; ethereumHexAddress: string };
};

class FakeRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  readonly ports: string[] = [];

  constructor(private readonly responder: (msg: Message<unknown>) => unknown) {}

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    this.ports.push(port);
    this.messages.push(msg);
    return Promise.resolve(this.responder(msg) as never);
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }
}

function makeKeyInfo(id: string, isSelected = false): KeyInfo {
  return {
    id,
    name: `account-${id}`,
    type: "mnemonic",
    isSelected,
    insensitive: {},
  };
}

function fulfilledRow(row: FakeRow): Record<string, unknown> {
  return {
    status: "fulfilled",
    vaultId: row.vaultId,
    value: {
      bech32Address: row.bech32Address,
      ethereumHexAddress: row.cached?.ethereumHexAddress ?? "",
      pubKey: new Uint8Array(),
      address: new Uint8Array(),
      algo: "secp256k1",
      vaultId: row.vaultId,
    },
  };
}

function rejectedRow(row: FakeRow): Record<string, unknown> {
  return {
    status: "rejected",
    vaultId: row.vaultId,
    reason: { name: "Error", message: "Public key unavailable" },
    ...(row.cached ? { cached: row.cached } : {}),
  };
}

function rowsFor(rows: FakeRow[]): Record<string, unknown>[] {
  return rows.map((row) =>
    row.status === "fulfilled" ? fulfilledRow(row) : rejectedRow(row)
  );
}

function unwrapRows(
  rows: YourWalletsAddressRows | null
): YourWalletsAddressRows {
  expect(rows).not.toBeNull();
  return rows ?? {};
}

describe("your-wallets-address-sync (per-vault keyring-cosmos read)", () => {
  it("snapshots the listed wallets by vaultId, excluding the selected wallet", () => {
    const snapshot = makeYourWalletsAddressSnapshot("fetchhub-4", [
      makeKeyInfo("vault-1", true),
      makeKeyInfo("vault-2"),
      makeKeyInfo("vault-3"),
    ]);

    expect(snapshot.chainId).toBe("fetchhub-4");
    expect(snapshot.vaultIds).toEqual(["vault-2", "vault-3"]);
  });

  it("dispatches the GetCosmosKeysForEachVaultSettledMsg with the current chainId and the exact vaultIds", async () => {
    const acceptedMessages = jest.requireActual(
      "../../../../../background/build/keyring-cosmos/messages.js"
    ) as Record<string, unknown>;
    const GetCosmosKeysForEachVaultSettledMsg = acceptedMessages[
      "GetCosmosKeysForEachVaultSettledMsg"
    ] as new (chainId: string, vaultIds: string[]) => Message<unknown>;

    const requester = new FakeRequester(() => rowsFor([]));
    const snapshot = makeYourWalletsAddressSnapshot("fetchhub-4", [
      makeKeyInfo("vault-1", true),
      makeKeyInfo("vault-2"),
      makeKeyInfo("vault-3"),
    ]);

    await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [
        makeKeyInfo("vault-1", true),
        makeKeyInfo("vault-2"),
        makeKeyInfo("vault-3"),
      ],
    }));

    expect(requester.ports).toEqual([BACKGROUND_PORT]);
    const sent = requester.typed("GetCosmosKeysForEachVaultSettledMsg");
    expect(sent.length).toBe(1);
    expect(requester.messages[0]).toBeInstanceOf(
      GetCosmosKeysForEachVaultSettledMsg
    );
    expect(sent[0]["chainId"]).toBe("fetchhub-4");
    expect(sent[0]["vaultIds"]).toEqual(["vault-2", "vault-3"]);
  });

  it("keys results by vaultId even when the response order differs from the requested order", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-3",
          bech32Address: "cosmos1-third",
        },
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-second",
        },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2", "vault-3"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [makeKeyInfo("vault-2"), makeKeyInfo("vault-3")],
    }));

    const r = unwrapRows(rows);
    expect(r["vault-2"]).toEqual({
      state: "ready",
      address: "cosmos1-second",
    });
    expect(r["vault-3"]).toEqual({
      state: "ready",
      address: "cosmos1-third",
    });
  });

  it("binds per-vault cached addresses to their own vaultId and errors only the vault that failed", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-live",
        },
        {
          status: "rejected",
          vaultId: "vault-3",
          cached: {
            bech32Address: "cosmos1-cached",
            ethereumHexAddress: "0xcached",
          },
        },
        { status: "rejected", vaultId: "vault-4" },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2", "vault-3", "vault-4"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [
        makeKeyInfo("vault-2"),
        makeKeyInfo("vault-3"),
        makeKeyInfo("vault-4"),
      ],
    }));

    const r = unwrapRows(rows);
    expect(r["vault-2"]).toEqual({
      state: "ready",
      address: "cosmos1-live",
    });
    expect(r["vault-3"]).toEqual({
      state: "ready",
      address: "cosmos1-cached",
    });
    expect(r["vault-4"]).toEqual({ state: "error" });
  });

  it("drops the whole response when the chain being composed switched mid-flight", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-on-old-chain",
        },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "cosmoshub-4",
      keyInfos: [makeKeyInfo("vault-2")],
    }));

    expect(rows).toBeNull();
  });

  it("drops only the deleted vault row when a wallet is deleted mid-flight; survivors keep their own vaultId binding", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-second",
        },
        {
          status: "fulfilled",
          vaultId: "vault-3",
          bech32Address: "cosmos1-third",
        },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2", "vault-3"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [makeKeyInfo("vault-2")],
    }));

    const r = unwrapRows(rows);
    expect(r["vault-2"]).toEqual({
      state: "ready",
      address: "cosmos1-second",
    });
    expect(r["vault-3"]).toBeUndefined();
  });

  it("ignores response rows for vaultIds outside the dispatched snapshot (never positional binding)", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-ghost",
          bech32Address: "cosmos1-ghost",
        },
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-second",
        },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [makeKeyInfo("vault-2"), makeKeyInfo("vault-ghost")],
    }));

    const r = unwrapRows(rows);
    expect(Object.keys(r)).toEqual(["vault-2"]);
    expect(r["vault-ghost"]).toBeUndefined();
    expect(r["vault-2"]).toEqual({
      state: "ready",
      address: "cosmos1-second",
    });
  });

  it("drops the response when the consumer closed mid-flight (modal close)", async () => {
    const requester = new FakeRequester(() =>
      rowsFor([
        {
          status: "fulfilled",
          vaultId: "vault-2",
          bech32Address: "cosmos1-second",
        },
      ])
    );
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2"],
    };

    const rows = await syncYourWalletsAddresses(
      requester,
      snapshot,
      () => undefined
    );

    expect(rows).toBeNull();
  });

  it("a transport failure publishes error rows for live vaults, never a stale address, and nothing on a switched chain", async () => {
    const requester = new FakeRequester(() => {
      throw new Error("There is no router to send");
    });
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [makeKeyInfo("vault-2")],
    }));
    const r = unwrapRows(rows);
    expect(r["vault-2"]).toEqual({ state: "error" });

    const switched = await syncYourWalletsAddresses(
      requester,
      snapshot,
      () => ({
        chainId: "osmosis-1",
        keyInfos: [makeKeyInfo("vault-2")],
      })
    );
    expect(switched).toBeNull();
  });

  it("an unsettled row for a still-live vault ends as an error, never a stale address", async () => {
    const requester = new FakeRequester(() => rowsFor([]));
    const snapshot: YourWalletsAddressSnapshot = {
      chainId: "fetchhub-4",
      vaultIds: ["vault-2"],
    };

    const rows = await syncYourWalletsAddresses(requester, snapshot, () => ({
      chainId: "fetchhub-4",
      keyInfos: [makeKeyInfo("vault-2")],
    }));

    const r = unwrapRows(rows);
    expect(r["vault-2"]).toEqual({ state: "error" });
  });
});
