import { InteractionService } from "../interaction/service";
import { init as initInteraction } from "../interaction/init";
import { init as initCosmos } from "./init";
import { init as initEthereum } from "../keyring-ethereum/init";
import { KeyRingEthereumService } from "../keyring-ethereum/service";
import { RequestSignEthereumMsg } from "../keyring-ethereum/messages";
import { RequestCosmosSignAminoMsg } from "./messages";
import { PermissionService } from "../permission/service";
import { PermissionInteractiveService } from "../permission-interactive/service";
import { ApproveInteractionV2Msg } from "../interaction/messages";
import { ExtensionGuards } from "../../../router-extension/build/guard/extension";
import { Router, JSONUint8Array } from "@keplr-wallet/router";
import { EthSignType } from "@keplr-wallet/types";
import {
  makeADR36AminoSignDoc,
  verifyADR36AminoSignDoc,
} from "@keplr-wallet/cosmos";
import { KeyRingCosmosService } from "./service";
import { webcrypto } from "crypto";
import { MemoryKVStore } from "@keplr-wallet/common";
import { Bech32Address } from "@keplr-wallet/cosmos";
import { ChainInfo, ModularChainInfo } from "@keplr-wallet/types";
import { ChainsService } from "../chains/service";
import { ChainsUIService } from "../chains-ui/service";
import { VaultService } from "../vault/service";
import { KeyRingService } from "../keyring/service";
import { KeyRingMnemonicService } from "../keyring-mnemonic/service";

// Deterministic offline WebSocket transport for the sign-attempt tx-tracker
// path (KeyRingCosmosService.trackError -> real TendermintTxTracer). Only the
// transport class is replaced; the tracer and service lifecycle stay real.
// Node 22's undici WebSocket re-fires `error` synchronously from close(),
// which makes the tracer's error handler recurse forever (failWebsocket
// Connection -> onError -> close -> error ...). Browser WebSocket semantics —
// error and close each fire at most once, asynchronously, and close() on an
// already-failed socket is a no-op — are provided here. Restored in afterAll
// so the per-suite swap cannot leak into other suites of a runInBand run.
class OfflineWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = OfflineWebSocket.CONNECTING;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  constructor(_url: string, _protocols?: string | string[]) {
    setTimeout(() => {
      if (this.readyState === OfflineWebSocket.CLOSED) return;
      this.readyState = OfflineWebSocket.CLOSING;
      this.onerror?.({ type: "error" });
      if (this.readyState !== OfflineWebSocket.CLOSED) {
        this.readyState = OfflineWebSocket.CLOSED;
        this.onclose?.({ type: "close", code: 1006, reason: "offline" });
      }
    }, 0);
  }
  send(_data: unknown) {}
  close() {
    if (this.readyState >= OfflineWebSocket.CLOSING) return;
    this.readyState = OfflineWebSocket.CLOSED;
    setTimeout(
      () => this.onclose?.({ type: "close", code: 1006, reason: "offline" }),
      0
    );
  }
  addEventListener() {}
  removeEventListener() {}
}
const hostWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
beforeAll(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = OfflineWebSocket;
});
afterAll(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = hostWebSocket;
});

Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
const mnemonic = "abandon ".repeat(23) + "art";
const currency = {
  coinDenom: "TEST",
  coinMinimalDenom: "utest",
  coinDecimals: 6,
};
const chain = (
  chainId: string,
  features: string[] = [],
  evm = false
): ChainInfo => ({
  chainId,
  chainName: chainId,
  features,
  rpc: "https://rpc.invalid.example",
  rest: "https://rest.invalid.example",
  bip44: { coinType: 118 },
  bech32Config: Bech32Address.defaultBech32Config("test"),
  stakeCurrency: currency,
  currencies: [currency],
  feeCurrencies: [currency],
  ...(evm
    ? { evm: { chainId: 9001, rpc: "https://evm.invalid.example" } }
    : {}),
});
const bitcoin: ModularChainInfo = {
  chainId: "bip122:public:native-segwit",
  chainName: "Bitcoin",
  linkedChainKey: "bitcoin",
  bitcoin: {
    chainId: "bip122:public",
    rpc: "https://btc.invalid.example",
    rest: "https://btc.invalid.example",
    bip44: { coinType: 0 },
    currencies: [currency],
  },
};
const starknet: ModularChainInfo = {
  chainId: "starknet:public",
  chainName: "Starknet",
  starknet: {
    chainId: "starknet:public",
    rpc: "https://stark.invalid.example",
    currencies: [],
    ethContractAddress: "0x1",
    strkContractAddress: "0x2",
  },
};
async function setup() {
  const vault = new VaultService(new MemoryKVStore("approval-vault"));
  await vault.init();
  const analytics = {
    logEvent: jest.fn(),
    logEventIgnoreError: jest.fn(),
  } as unknown as ConstructorParameters<typeof ChainsService>[5];
  const interaction = new InteractionService(
    { sendMessage: async () => undefined } as any,
    { getIsEnabled: () => false } as any
  );
  const chains = new ChainsService(
    new MemoryKVStore("approval-chains"),
    {
      kvStore: new MemoryKVStore("approval-migration"),
      updaterKVStore: new MemoryKVStore("approval-updater"),
    },
    [
      chain("cosmos-1"),
      chain("evm-1", ["eth-address-gen"], true),
      chain("cardano-preview", ["cardano"]),
      chain("cardano-mainnet", ["cardano"]),
      chain("cardano-unknown", ["cardano"]),
      chain("cardano-preprod"),
      chain("cardano-sanchonet", ["cardano"], true),
      bitcoin,
      starknet,
    ],
    [],
    { organizationName: "public", repoName: "unused", branchName: "unused" },
    analytics,
    interaction,
    undefined
  );
  const ui = new ChainsUIService(
    new MemoryKVStore("approval-ui"),
    chains,
    vault
  );
  const mnemonicRing = new KeyRingMnemonicService(vault);
  const service = new KeyRingService(
    new MemoryKVStore("approval-identity"),
    {
      kvStore: new MemoryKVStore("approval-old"),
      commonCrypto: {} as ConstructorParameters<
        typeof KeyRingService
      >[1]["commonCrypto"],
      chainsUIService: ui,
      getDisabledChainIdentifiers: async () => [],
    },
    { sendMessage: async () => undefined } as unknown as ConstructorParameters<
      typeof KeyRingService
    >[2],
    chains,
    ui,
    interaction,
    vault,
    analytics,
    {} as ConstructorParameters<typeof KeyRingService>[8],
    [mnemonicRing]
  );
  await service.init();
  const id = await service.createMnemonicKeyRing(
    mnemonic,
    { account: 1, change: 0, addressIndex: 0 },
    "public-approval-wallet",
    "public-approval-password"
  );
  return {
    vault,
    chains,
    ui,
    service,
    mnemonicRing,
    id,
    analytics,
    interaction,
  };
}

class ApprovalRouter extends Router {
  captures: { uri: string; data: any }[] = [];
  constructor() {
    super((sender) => ({
      sender,
      isInternalMsg: true,
      requestInteraction: async (uri: string, message: any) => {
        this.captures.push({ uri, data: message.data });
        return undefined as any;
      },
    }));
  }
  protected attachHandler() {}
  protected detachHandler() {}
  async send(message: any) {
    return JSONUint8Array.unwrap(
      await this.handleMessage(
        {
          type: message.type(),
          msg: JSONUint8Array.wrap({
            ...message,
            origin: "https://public.example",
          }),
        },
        {
          id: "public",
          url: "https://public.example",
          tab: { id: 1, windowId: 1 } as any,
        }
      )
    );
  }
}
async function fixture() {
  const f = await setup();
  const permission = new PermissionService(
    new MemoryKVStore("C4A-permission"),
    [],
    f.interaction,
    f.chains
  );
  const interactive = new PermissionInteractiveService(
    new MemoryKVStore("C4A-interactive"),
    permission,
    f.service,
    f.chains
  );
  const cosmos = new KeyRingCosmosService(
    f.chains,
    f.service,
    f.interaction,
    f.ui,
    f.analytics,
    {} as any,
    [],
    {}
  );
  const ethereum = new KeyRingEthereumService(
    f.chains,
    f.service,
    cosmos,
    f.interaction,
    f.analytics,
    permission,
    interactive,
    {} as any,
    {} as any
  );
  const router = new ApprovalRouter();
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  initInteraction(router, f.interaction);
  initCosmos(router, cosmos, interactive);
  initEthereum(router, ethereum, interactive);
  await router.listen("background");
  return { ...f, router, cosmos, ethereum, permission };
}
async function capture(
  f: Awaited<ReturnType<typeof fixture>>,
  pending: Promise<any>
) {
  void pending.catch(() => {});
  for (let i = 0; i < 100 && !f.router.captures.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 2));
  if (!f.router.captures.length) return { error: await pending };
  return f.router.captures.shift()!;
}
it("real Cosmos producer/router/vault signs requested B without changing selection", async () => {
  const f = await fixture();
  const select = jest.spyOn(f.chains, "selectChainWithAck");
  const key = await f.cosmos.getKey(f.id, "cosmos-1");
  const doc = {
    chain_id: "cosmos-1",
    account_number: "0",
    sequence: "0",
    fee: { gas: "0", amount: [] },
    msgs: [],
    memo: "public",
  };
  const pending = f.router.send(
    new RequestCosmosSignAminoMsg("cosmos-1", key.bech32Address, doc, {})
  );
  const captured = await capture(f, pending);
  expect(captured).toHaveProperty("uri", "/sign");
  const data = (captured as any).data;
  expect(data.data.chainId).toBe("cosmos-1");
  const approval = f.router.send(
    new ApproveInteractionV2Msg(data.id, { newSignDoc: doc })
  );
  const result: any = await pending;
  await approval;
  expect(result.signed.chain_id).toBe("cosmos-1");
  expect(result.signature.signature).toBeTruthy();
  expect(select).not.toHaveBeenCalled();
});
it("real lawful Cosmos ADR36 positive verifies independently and generic Cardano denies", async () => {
  const f = await fixture();
  const key = await f.cosmos.getKey(f.id, "cosmos-1");
  const doc = makeADR36AminoSignDoc(
    key.bech32Address,
    "public requested context"
  );
  const pending = f.router.send(
    new RequestCosmosSignAminoMsg("cosmos-1", key.bech32Address, doc, {})
  );
  const captured: any = await capture(f, pending);
  expect(captured.uri).toBe("/sign");
  const approval = f.router.send(
    new ApproveInteractionV2Msg(captured.data.id, { newSignDoc: doc })
  );
  const result: any = await pending;
  await approval;
  expect(
    verifyADR36AminoSignDoc(
      "test",
      result.signed,
      new Uint8Array(Buffer.from(result.signature.pub_key.value, "base64")),
      new Uint8Array(Buffer.from(result.signature.signature, "base64"))
    )
  ).toBe(true);
  await expect(
    f.router.send(
      new RequestCosmosSignAminoMsg(
        "cardano-preview",
        key.bech32Address,
        doc,
        {}
      )
    )
  ).rejects.toThrow(/not supported for cardano/);
});
it("actual EVM producer uses /sign-ethereum and real selected vault signing", async () => {
  const f = await fixture();
  const key = await f.cosmos.getKey(f.id, "evm-1");
  const message = new Uint8Array(Buffer.from("public Ethereum context"));
  const pending = f.router.send(
    new RequestSignEthereumMsg(
      "evm-1",
      key.ethereumHexAddress,
      message,
      EthSignType.MESSAGE
    )
  );
  const captured: any = await capture(f, pending);
  expect(captured.uri).toBe("/sign-ethereum");
  expect(captured.data.data.chainId).toBe("evm-1");
  const approval = f.router.send(
    new ApproveInteractionV2Msg(captured.data.id, { signingData: message })
  );
  const signature: any = await pending;
  await approval;
  expect(signature).toHaveLength(65);
});

it("actual typed Secret20 PermissionService producer routes to viewing approval and grants only captured chain", async () => {
  const f = await fixture();
  const env = {
    isInternalMsg: false,
    sender: { tab: { id: 1, windowId: 1 } },
    requestInteraction: async (_uri: string, message: any) => {
      f.router.captures.push({ uri: message.data.uri, data: message.data });
    },
  } as any;
  const pending = f.permission.grantPermission(
    env,
    ["cosmos-1"],
    "secret20-viewing-key",
    ["https://public.example"],
    {
      permissionTypeForMessage: "secret20-viewing-key",
      interactionData: { contractAddress: "test1public" },
    }
  );
  const captured: any = await capture(f, pending);
  expect(captured.uri).toBe("/access/viewing-key");
  expect(captured.data.data.options.permissionTypeForMessage).toBe(
    "secret20-viewing-key"
  );
  const approval = f.router.send(
    new ApproveInteractionV2Msg(captured.data.id, undefined)
  );
  await pending;
  await approval;
  expect(() =>
    f.permission.checkPermission(
      env,
      "cosmos-1",
      "secret20-viewing-key",
      "https://public.example"
    )
  ).not.toThrow();
});
