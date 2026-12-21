import React from "react";
import { createRoot, Root } from "react-dom/client";
import { act, Simulate } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
jest.mock("@keplr-wallet/background", () =>
  jest.requireActual("@keplr-wallet/background/build/cardano/messages")
);
jest.mock("@keplr-wallet/cardano", () => ({
  ...jest.requireActual("@keplr-wallet/common/build/network-family"),
  ...jest.requireActual("@keplr-wallet/cardano/build/utils/ui-error-contract"),
}));
const send = jest.fn();
jest.mock("@keplr-wallet/router-extension", () => ({
  InExtensionMessageRequester: jest.fn(() => ({
    sendMessage: (...args: unknown[]) => send(...args),
  })),
}));
import { BlockfrostSettingsView } from "./index";
const metadata = (chainId = "cardano-preview") => ({
  locked: false,
  chainId,
  network: chainId.slice(8),
  hasCustomKey: true,
  useCustomKey: false,
  maskedProjectId: "publ...cret",
  projectId: "public-synthetic-secret",
});
let root: Root, container: HTMLDivElement;
const settle = async () => {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await Promise.resolve();
    });
};
const render = (chainId = "cardano-preview", unlocked = true) =>
  act(() => {
    root.render(
      <MemoryRouter>
        <BlockfrostSettingsView chainId={chainId} unlocked={unlocked} />
      </MemoryRouter>
    );
  });
const input = () =>
  container.querySelector<HTMLInputElement>("#blockfrost-project-id");
const button = (text: string) => {
  const result = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === text
  );
  if (!result) throw new Error("Missing button: " + text);
  return result;
};
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  send.mockReset();
  send.mockResolvedValue(metadata());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
it("shows saved mask without retaining/rendering full key; password input and enable reuse saved key", async () => {
  render();
  await settle();
  expect(container.textContent).toContain("publ...cret");
  expect(container.textContent).not.toContain("public-synthetic-secret");
  expect(input()?.type).toBe("password");
  act(() =>
    container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  );
  await settle();
  expect(
    send.mock.calls.some(
      ([, msg]) =>
        msg.type() === "cardano-set-blockfrost-credentials" &&
        msg.useCustomKey === true &&
        msg.projectId === undefined
    )
  ).toBe(true);
});
it("network switch and lock remount discard draft secret and stale Get response", async () => {
  let release!: (value: unknown) => void;
  send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  render();
  render("cardano-preprod");
  await settle();
  act(() => {
    input()!.value = "public-unsaved-secret";
    Simulate.change(input()!);
  });
  render("cardano-preprod", false);
  await act(async () => {
    release({ ...metadata(), maskedProjectId: "OLDMASK" });
  });
  await settle();
  expect(input()).toBeNull();
  expect(container.textContent).not.toContain("OLDMASK");
  expect(container.textContent).not.toContain("public-unsaved-secret");
});
it("unverified save requires explicit confirmation and safe status", async () => {
  let sets = 0;
  send.mockImplementation((_port, msg) => {
    if (msg.type() === "cardano-get-blockfrost-credentials")
      return Promise.resolve({
        ...metadata(),
        hasCustomKey: false,
        maskedProjectId: undefined,
      });
    sets++;
    return sets === 1
      ? Promise.reject(
          new Error("blockfrost_credentials_requires_confirmation")
        )
      : Promise.resolve(undefined);
  });
  render();
  await settle();
  act(() => {
    input()!.value = "public-new-key";
    Simulate.change(input()!);
  });
  act(() => button("Save").click());
  await settle();
  expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(sets).toBe(1);
  act(() => button("Save anyway").click());
  await settle();
  expect(container.textContent).toContain("Blockfrost settings saved");
  expect(
    send.mock.calls.some(([, msg]) => msg.allowUnverifiedSave === true)
  ).toBe(true);
});
