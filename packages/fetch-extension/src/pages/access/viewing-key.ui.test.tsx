/** @jest-environment jsdom */
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import { IntlProvider } from "react-intl";
import { observable, runInAction } from "mobx";
import { TextEncoder, TextDecoder } from "util";
import { webcrypto } from "crypto";
Object.assign(globalThis, {
  TextEncoder,
  TextDecoder,
  IS_REACT_ACT_ENVIRONMENT: true,
  Uint8Array: Object.getPrototypeOf(Buffer.prototype).constructor,
});
Object.defineProperty(globalThis, "crypto", {
  value: webcrypto,
  configurable: true,
});
let mockStore: any;
const mockClose = jest.fn();
jest.mock("@keplr-wallet/background", () => ({
  ...jest.requireActual("../../../../background/src/interaction/messages"),
  ...jest.requireActual("../../../../background/src/interaction/foreground"),
  ...jest.requireActual("../../../../background/src/permission/messages"),
  ...jest.requireActual("../../../../background/src/permission/types"),
}));
jest.mock("../../stores", () => ({ useStore: () => mockStore }));
jest.mock(
  "@hooks/interaction",
  () => jest.requireActual("../../hooks/interaction"),
  { virtual: true }
);
jest.mock(
  "@utils/side-panel",
  () => ({ handleExternalInteractionWithNoProceedNext: () => mockClose() }),
  { virtual: true }
);
jest.mock(
  "@components-v2/buttons/button",
  () => ({
    ButtonV2: ({ text, onClick, disabled }: any) => (
      <button disabled={disabled} onClick={onClick}>
        {text}
      </button>
    ),
  }),
  { virtual: true }
);
jest.mock(
  "@layouts/empty-layout",
  () => ({ EmptyLayout: ({ children }: any) => <main>{children}</main> }),
  { virtual: true }
);
import { Secret20ViewingKeyAccessPage } from "./viewing-key";
import { InteractionStore } from "../../../../stores-core/src/core/interaction/interaction";
import { PermissionStore } from "../../../../stores-core/src/core/interaction/permission";
import { InteractionService } from "../../../../background/src/interaction/service";
import { init } from "../../../../background/src/interaction/init";
import { ExtensionGuards } from "../../../../router-extension/src/guard/extension";
import { Router, JSONUint8Array } from "@keplr-wallet/router";
class TestRouter extends Router {
  protected attachHandler() {}
  protected detachHandler() {}
  async send(msg: any) {
    return JSONUint8Array.unwrap(
      await this.handleMessage(
        {
          type: msg.type(),
          msg: JSONUint8Array.wrap({
            ...msg,
            origin: "https://public.example",
          }),
        },
        { id: "public", url: "https://public.example" }
      )
    );
  }
}
const permission = (
  chainIds = ["secret-1"],
  marker = "secret20-viewing-key"
) => ({
  chainIds,
  type: "viewing-key",
  origins: ["https://public.example"],
  options: {
    permissionTypeForMessage: marker,
    interactionData: { contractAddress: "secret1public" },
  },
});
const chains = ["cosmos-1", "secret-1", "other-1"].map((chainId) => ({
  chainId,
  chainName: chainId,
  features: [],
}));
async function fixture(
  data = permission(),
  successor = false,
  includeBasic = true
) {
  const router = new TestRouter((sender) => ({
    sender,
    isInternalMsg: true,
    requestInteraction: async () => {
      throw Error("unexpected route");
    },
  }));
  router.addGuard(ExtensionGuards.checkMessageIsInternal);
  router.addGuard(ExtensionGuards.checkOriginIsValid);
  const service = new InteractionService(
    { sendMessage: async () => undefined } as any,
    { getIsEnabled: () => false } as any
  );
  init(router, service);
  await router.listen("background");
  const approved = jest.fn(),
    rejected = jest.fn();
  const enqueue = async (payload: any) => {
    let capture: any;
    void service
      .waitApproveV2(
        {
          isInternalMsg: true,
          sender: { tab: { id: 1, windowId: 1 } },
          requestInteraction: async (_uri: string, msg: any) => {
            capture = msg.data;
          },
        } as any,
        "/access/viewing-key",
        "permission",
        payload,
        (result: any) => {
          approved(result);
          return result;
        }
      )
      .catch((error) => rejected(error));
    for (let i = 0; i < 30 && !capture; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (!capture) throw Error("no permission");
    return capture;
  };
  const basic = includeBasic
    ? await enqueue(permission(["cosmos-1"], "basic"))
    : undefined;
  const waiting = await enqueue(data);
  const next = successor ? await enqueue(permission()) : undefined;
  const requester = {
    sendMessage: async (_port: string, msg: any) => router.send(msg),
  };
  const interaction = new InteractionStore(
    new TestRouter((sender) => ({ sender, isInternalMsg: true } as any)),
    requester as any
  );
  await interaction.init();
  const store = new PermissionStore(
    interaction,
    { syncPermissionsFromBackground: async () => {} } as any,
    requester as any
  );
  mockStore = {
    permissionStore: store,
    chainStore: observable(
      {
        chainInfos: chains,
        current: chains[0],
        selectedChainId: "cosmos-1",
        selectChain: jest.fn(),
      },
      { selectChain: false }
    ),
    keyRingStore: observable({
      selectedKeyInfo: { id: "wallet-a" },
      status: "unlocked",
    }),
  };
  return { interaction, store, approved, rejected, waiting, basic, next };
}
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  mockClose.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render() {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/?interaction=true"]}>
        <IntlProvider locale="en" onError={() => {}}>
          <Secret20ViewingKeyAccessPage />
        </IntlProvider>
      </MemoryRouter>
    )
  );
}
function button(id: string) {
  const result = Array.from(host.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(id)
  );
  if (!result) throw Error("missing " + id + ": " + host.textContent);
  return result;
}
async function click(id: string) {
  await act(async () => {
    button(id).click();
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}
it("actual typed viewing B survives selected A→C, approves via actual store/router and retains generic queue", async () => {
  const f = await fixture();
  await render();
  expect(host.textContent).toContain("secret-1");
  await act(async () =>
    runInAction(() => {
      mockStore.chainStore.current = chains[2];
      mockStore.chainStore.selectedChainId = "other-1";
    })
  );
  expect(mockStore.chainStore.selectChain).not.toHaveBeenCalled();
  await click("button.approve");
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(f.store.waitingPermissionDatas.map((item) => item.id)).toContain(
    f.basic.id
  );
});
it("successor remains open after captured viewing approval and stale cleanup", async () => {
  const f = await fixture(permission(), true);
  await render();
  await click("button.approve");
  expect(f.approved).toHaveBeenCalledTimes(1);
  expect(mockClose).not.toHaveBeenCalled();
  expect(f.store.waitingSecret20ViewingKeyAccessPermissions[0].id).toBe(
    f.next.id
  );
});
it.each(["wallet", "lock", "chain", "replacement"])(
  "captured click cannot act after %s drift",
  async (mode) => {
    const f = await fixture();
    await render();
    const captured = button("button.approve");
    await act(async () =>
      runInAction(() => {
        if (mode === "wallet")
          mockStore.keyRingStore.selectedKeyInfo = { id: "wallet-b" };
        if (mode === "lock") mockStore.keyRingStore.status = "locked";
        if (mode === "chain")
          f.interaction.data = [
            f.basic,
            { ...f.waiting, data: permission(["other-1"]) },
          ];
        if (mode === "replacement")
          f.interaction.data = [f.basic, { ...f.waiting, id: "successor" }];
      })
    );
    await act(async () => {
      captured.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(f.approved).not.toHaveBeenCalled();
    expect(f.rejected).not.toHaveBeenCalled();
  }
);
it("registry catch-up re-evaluates same waiting request without mount selection", async () => {
  const f = await fixture();
  mockStore.chainStore.chainInfos = [chains[0]];
  await render();
  expect(host.textContent).toContain("unknown_chain");
  await act(async () =>
    runInAction(() => {
      mockStore.chainStore.chainInfos = chains;
    })
  );
  expect(host.textContent).toContain("secret-1");
  expect(f.store.waitingSecret20ViewingKeyAccessPermissions[0].id).toBe(
    f.waiting.id
  );
  await click("button.reject");
  expect(f.rejected).toHaveBeenCalledTimes(1);
});
it.each([[[]], [["secret-1", "other-1"]]])(
  "malformed request %s has safe captured reject",
  async (ids) => {
    const f = await fixture(permission(ids));
    await render();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await click("Reject request");
    expect(f.rejected).toHaveBeenCalledTimes(1);
    expect(f.store.waitingPermissionDatas.map((item) => item.id)).toContain(
      f.basic.id
    );
  }
);

it("malformed shell reject closes external popup only after the typed queue becomes empty", async () => {
  const f = await fixture(permission([]), false, false);
  await render();
  await click("Reject request");
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
});
