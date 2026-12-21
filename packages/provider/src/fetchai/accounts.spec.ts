import { FetchAccount } from "./core";
import { MessageRequester } from "@keplr-wallet/router";
import { Keplr } from "@keplr-wallet/types";
import { ListCosmosAccountsMsg } from "../types/msgs";
const key = {
  vaultId: "vault-A",
  bech32Address: "addr_test_public",
  ethereumHexAddress: "",
  algo: "cardano_address_only",
};
function setup(response: unknown) {
  const sendMessage = jest
    .fn()
    .mockResolvedValueOnce({ chainId: "cardano-preview" })
    .mockResolvedValueOnce(response);
  const account = new FetchAccount(
    { sendMessage } as MessageRequester,
    {} as Keplr
  );
  return { account, sendMessage };
}
test("preserves stable IDs and retained successes around rejected/null/malformed rows", async () => {
  const { account, sendMessage } = setup([
    null,
    {
      status: "rejected",
      vaultId: "vault-B",
      reason: { message: "unsupported" },
    },
    { status: "fulfilled", value: null },
    { status: "fulfilled", vaultId: "wrong", value: key },
    { status: "fulfilled", vaultId: "vault-A", value: key },
  ]);
  expect(await account.listAccounts()).toEqual([{ ...key, EVMAddress: "" }]);
  const msg = sendMessage.mock.calls[1][1];
  expect(msg).toBeInstanceOf(ListCosmosAccountsMsg);
  expect(msg.chainId).toBe("cardano-preview");
  expect(msg.vaultIds).toBeUndefined();
});
test.each([null, undefined, {}, "invalid"])(
  "rejects malformed settled envelope %p",
  async (response) => {
    await expect(setup(response).account.listAccounts()).rejects.toThrow(
      "Invalid account list response"
    );
  }
);
test("an empty settled list is valid", async () => {
  expect(await setup([]).account.listAccounts()).toEqual([]);
});
