/**
 * Mobile RootStore signing-path wiring against the shared interaction
 * stores.
 *
 * `src/stores/root.tsx` composes `InteractionStore` and
 * `SignInteractionStore` from the `@keplr-wallet/stores-core` exports (the
 * interaction stores themselves are covered by their own suites). Like
 * `keyring-root-wiring.test.ts` kept next to this suite, constructing the
 * whole mobile RootStore under jest would drag the native RN app graph, so
 * the wiring is checked in two layers:
 *  1. the classes are exercised exactly the way the mobile root
 *     composes them — `new InteractionStore(RNRouterUI(RNEnv.produceEnv),
 *     msgRequester)` + `new SignInteractionStore(interactionStore)` at the
 *     BACKGROUND_PORT message seam with a fake transport — and
 *  2. the composition bytes of `src/stores/root.tsx` are asserted (production
 *     import placement, constructor arity/order, RN edges unchanged), plus a
 *     removed-API absence scan over the signing-path consumer files and the
 *     production import/callsite bytes proving
 *     `modals/sign/sign-approval-binding.ts` is live wiring, not dead code.
 */
import * as fs from "fs";
import * as path from "path";

import {
  InteractionStore,
  SignInteractionStore,
} from "@keplr-wallet/stores-core";
import { PlainObject } from "@keplr-wallet/background";
import {
  BACKGROUND_PORT,
  Message,
  MessageRequester,
} from "@keplr-wallet/router";

import { RNRouterUI } from "../router/rn-router";
import { RNEnv } from "../router/env";

// Harness necessity, not a behavior statement (same recipe as the other
// wiring suites):
// the `@keplr-wallet/background` root barrel is re-pointed at the
// in-repo builds (real interaction message classes, real interaction
// foreground init/service, real interaction + keyring types); the ESM-only
// Cardano SDK edges and both @cosmjs/encoding copies are stubbed. Every
// keplr class under test (stores-core InteractionStore/SignInteractionStore,
// cosmos SignDocWrapper, router, mobile RNRouterUI/RNEnv) is loaded for real.
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../background/build/interaction/messages.js"),
  ...jest.requireActual(
    "../../../background/build/interaction/foreground/index.js"
  ),
  ...jest.requireActual("../../../background/build/interaction/types.js"),
  ...jest.requireActual("../../../background/build/keyring/messages.js"),
  ...jest.requireActual("../../../background/build/keyring/types.js"),
}));
jest.mock("@cardano-sdk/web-extension", () => ({
  createPersistentCacheStorage: jest.fn(),
}));
jest.mock("@cardano-sdk/tx-construction", () => ({
  CIP20: {},
  minAdaRequired: jest.fn(),
}));
jest.mock("@cardano-sdk/key-management", () => ({
  AddressType: {},
  KeyRole: {},
}));
jest.mock("../../../../node_modules/@cosmjs/encoding", () => ({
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

const FETCH_CHAIN_ID = "fetchhub-4";

type WaitingEntry = {
  id: string;
  type: string;
  isInternal: boolean;
  tabId: number | undefined;
  windowId: number | undefined;
  uri: string;
  data: {
    origin: string;
    chainId: string;
    mode: "amino";
    signer: string;
    pubKey: Uint8Array;
    signDoc: Record<string, unknown>;
    signOptions: PlainObject;
    keyType: string;
    keyInsensitive: PlainObject;
  };
};

function waitingSign(id: string, memo: string): WaitingEntry {
  return {
    id,
    type: "request-sign-cosmos",
    isInternal: false,
    tabId: undefined,
    windowId: undefined,
    uri: `https://keplr_wc_virtual.${id}/`,
    data: {
      origin: `https://keplr_wc_virtual.${id}/`,
      chainId: FETCH_CHAIN_ID,
      mode: "amino",
      signer: "fetch1ownerAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      pubKey: Uint8Array.from([2, 1, 2, 3]),
      signDoc: {
        chain_id: FETCH_CHAIN_ID,
        account_number: "5",
        sequence: "2",
        fee: { gas: "80000", amount: [{ denom: "afet", amount: "2000" }] },
        msgs: [],
        memo,
      },
      signOptions: {},
      keyType: "mnemonic",
      keyInsensitive: {},
    },
  };
}

class FakeRequester implements MessageRequester {
  readonly messages: Message<unknown>[] = [];
  readonly ports: string[] = [];
  waiting: WaitingEntry[] = [];

  sendMessage<M extends Message<unknown>>(
    port: string,
    msg: M
  ): Promise<M extends Message<infer R> ? R : never> {
    this.ports.push(port);
    this.messages.push(msg);
    const payload = msg as unknown as Record<string, unknown>;
    switch (msg.type()) {
      case "GetInteractionWaitingDataArrayMsg":
        return Promise.resolve(this.waiting.slice() as never);
      case "approve-interaction-v2":
        this.waiting = this.waiting.filter(
          (entry) => entry.id !== payload["id"]
        );
        return Promise.resolve(undefined as never);
      case "reject-interaction":
        this.waiting = this.waiting.filter(
          (entry) => entry.id !== payload["id"]
        );
        return Promise.resolve(undefined as never);
      default:
        return Promise.reject(
          new Error(`unexpected message type: ${msg.type()}`)
        );
    }
  }

  typed(type: string): Record<string, unknown>[] {
    return this.messages
      .filter((msg) => msg.type() === type)
      .map((msg) => msg as unknown as Record<string, unknown>);
  }

  types(): string[] {
    return this.messages.map((msg) => msg.type());
  }
}

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

describe("mobile RootStore signing composition (stores-core classes)", () => {
  it("composes InteractionStore(router, requester) + SignInteractionStore(interactionStore) exactly like root.tsx and drives the message seam", async () => {
    const requester = new FakeRequester();
    requester.waiting = [waitingSign("sign-1", "m1")];

    // Exactly the composition src/stores/root.tsx builds (the
    // RNMessageRequesterInternal edge is the seam replaced by the fake
    // transport).
    const router = new RNRouterUI(RNEnv.produceEnv);
    const interactionStore = new InteractionStore(router, requester);
    const signInteractionStore = new SignInteractionStore(interactionStore);

    for (let i = 0; i < 20; i++) {
      if (interactionStore.isInitialized) break;
      await tick(0);
    }

    // Accepted refresh semantics over GetInteractionWaitingDataArrayMsg at
    // the BACKGROUND_PORT seam — no fake waitingData assignment.
    expect(requester.types()[0]).toBe("GetInteractionWaitingDataArrayMsg");
    expect(requester.ports[0]).toBe(BACKGROUND_PORT);

    const waiting = signInteractionStore.waitingData;
    if (!waiting) {
      throw new Error("fixture missing waiting data");
    }
    expect(waiting.id).toBe("sign-1");
    expect(waiting.data.chainId).toBe(FETCH_CHAIN_ID);
    expect(waiting.data.origin).toBe(`https://keplr_wc_virtual.sign-1/`);
    expect(waiting.data.signDocWrapper.chainId).toBe(FETCH_CHAIN_ID);

    await signInteractionStore.approveWithProceedNext(
      "sign-1",
      waiting.data.signDocWrapper,
      undefined,
      () => undefined
    );
    const approves = requester.typed("approve-interaction-v2");
    expect(approves.length).toBe(1);
    expect(approves[0]["id"]).toBe("sign-1");

    // The id guard: a never-displayed id throws before the seam
    // (rejectCapturedSignRequest in production binds the captured id).
    await expect(
      signInteractionStore.rejectWithProceedNext(
        "sign-2-missing",
        () => undefined
      )
    ).rejects.toThrow("interaction_replaced");
    expect(requester.typed("reject-interaction").length).toBe(0);
  });
});

describe("composition and removed-API absence", () => {
  const srcRoot = path.resolve(__dirname, "..");

  const readSrc = (relative: string) =>
    fs.readFileSync(path.join(srcRoot, relative), "utf8");

  const stripComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");

  const consumerFiles = [
    "stores/root.tsx",
    "modals/sign/index.tsx",
    "modals/sign/sign-approval-binding.ts",
    "providers/interaction-modals-provider/index.tsx",
  ];

  function callArgs(root: string, callSite: string): string[] {
    const start = root.indexOf(callSite);
    expect(start).toBeGreaterThan(-1);

    const open = start + callSite.length - 1;
    let depth = 0;
    let end = -1;
    const args: string[] = [];
    let current = "";
    for (let i = open; i < root.length; i++) {
      const char = root[i];
      if (char === "(" || char === "{" || char === "[") {
        depth++;
        if (depth === 1) {
          continue;
        }
      }
      if (char === ")" || char === "}" || char === "]") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
      if (depth === 1 && char === ",") {
        args.push(current.trim());
        current = "";
        continue;
      }
      if (depth >= 1) {
        current += char;
      }
    }
    args.push(current.trim());
    expect(end).toBeGreaterThan(open);
    return args;
  }

  it("RootStore imports the signing stores from the stores-core, never from the removed @keplr-wallet/stores exports", () => {
    const root = stripComments(readSrc("stores/root.tsx"));

    for (const name of ["InteractionStore", "SignInteractionStore"]) {
      expect(
        new RegExp(
          `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"@keplr-wallet\\/stores"`
        ).test(root)
      ).toBe(false);
      expect(
        new RegExp(
          `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"@keplr-wallet\\/stores-core"`
        ).test(root)
      ).toBe(true);
    }
    // The other interaction consumers use the same workspace store package.
    for (const name of [
      "TokensStore",
      "LedgerInitStore",
      "PermissionStore",
      "ChainSuggestStore",
    ]) {
      expect(
        new RegExp(
          `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"@keplr-wallet\\/stores-core"`
        ).test(root)
      ).toBe(true);
    }
    expect(root.includes("RNRouterUI")).toBe(true);
    expect(root.includes("RNMessageRequesterInternal")).toBe(true);
    expect(root.includes('"pbkdf2"')).toBe(false);
  });

  it("RootStore constructs the InteractionStore + SignInteractionStore with the arity and order", () => {
    const root = stripComments(readSrc("stores/root.tsx"));

    const interactionArgs = callArgs(root, "new InteractionStore(");
    expect(interactionArgs.length).toBe(2);
    expect(interactionArgs[0]).toBe("router");
    expect(interactionArgs[1]).toContain("RNMessageRequesterInternal");

    const signArgs = callArgs(root, "new SignInteractionStore(");
    expect(signArgs.length).toBe(1);
    expect(signArgs[0]).toBe("this.interactionStore");

    // "Order is important.": the interaction store is composed before its
    // consumers, and the sign store binds the same instance.
    expect(root.indexOf("new InteractionStore(")).toBeLessThan(
      root.indexOf("new SignInteractionStore(")
    );
    expect(root.indexOf("new InteractionStore(")).toBeLessThan(
      root.indexOf("new PermissionStore(")
    );
    expect(root.indexOf("new InteractionStore(")).toBeLessThan(
      root.indexOf("new LedgerInitStore(")
    );
    expect(root.indexOf("new InteractionStore(")).toBeLessThan(
      root.indexOf("new ChainSuggestStore(")
    );
  });

  it("the modal and provider execute the production binding module (not dead code), with the captured-id guards wired", () => {
    const modal = stripComments(readSrc("modals/sign/index.tsx"));
    const provider = stripComments(
      readSrc("providers/interaction-modals-provider/index.tsx")
    );

    expect(/from "\.\/sign-approval-binding"/.test(modal)).toBe(true);
    for (const productionCall of [
      "prepareSignRequest(",
      "captureRequestedOwner(",
      "approveCapturedSignRequest(",
      "rejectCapturedSignRequest(",
    ]) {
      expect(modal.includes(productionCall)).toBe(true);
    }
    expect(/from "modals\/sign\/sign-approval-binding"/.test(provider)).toBe(
      true
    );
    expect(provider.includes("rejectDisplayedSignRequest(")).toBe(true);
    expect(provider.includes("displayedSignInteractionId")).toBe(true);
  });

  it("no signing-path consumer file uses a removed signing API or the unguarded sign rejectAll", () => {
    const removedUsage =
      /(approveAndWaitEnd|\.data\.msgOrigin|\.data\.ethSignType|signInteractionStore\s*\??\.\s*isLoading|signInteractionStore\s*\??\.\s*rejectAll)/g;

    const hits: string[] = [];
    for (const file of consumerFiles) {
      const source = stripComments(readSrc(file));
      let match = removedUsage.exec(source);
      while (match) {
        hits.push(`${file}: ${match[0]}`);
        match = removedUsage.exec(source);
      }
    }

    // Machine count guard: the scan really visited the whole file list.
    expect(consumerFiles.length).toBe(4);
    expect(hits).toEqual([]);
  });

  it("the signing stack resolves to the in-repo builds, not packages/mobile/node_modules stale copies", () => {
    const staleMobileCopy = path.join("packages", "mobile", "node_modules");

    for (const specifier of [
      "@keplr-wallet/stores-core",
      "@keplr-wallet/background",
      "@keplr-wallet/cosmos",
      "@keplr-wallet/router",
    ]) {
      const resolved = require.resolve(specifier);
      expect(resolved).not.toContain(staleMobileCopy);
      expect(resolved).toContain(
        path.join("packages", specifier.replace("@keplr-wallet/", ""))
      );
    }
  });
});
