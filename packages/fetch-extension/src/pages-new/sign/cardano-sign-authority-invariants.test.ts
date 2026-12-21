import { readFreshSignTicket } from "./sign-switch-cta";
import { SignTicketUiCache } from "./sign-ticket-ui-cache";
const context = {
  selection: { chainId: "cardano-preview", revision: 2 },
  owner: {
    bootId: "boot",
    vaultId: "A",
    accountIndex: 0,
    identityRevision: 1,
    vaultSessionEpoch: 1,
  },
};
it.each([
  { chainId: "cosmos-1", revision: 2 },
  { chainId: "cardano-preprod", revision: 2 },
  { chainId: "cardano-preview", revision: 4 },
])(
  "full network/revision %j never trusts projected equality",
  async (selection) => {
    const ticket = jest.fn(async () => true);
    expect(
      await readFreshSignTicket(
        new SignTicketUiCache(),
        context,
        async () => ({ ...context, selection }),
        ticket,
        () => true
      )
    ).toBe(false);
    expect(ticket).not.toHaveBeenCalled();
  }
);
it("read errors never grant context; ticket errors fail closed", async () => {
  expect(
    await readFreshSignTicket(
      new SignTicketUiCache(),
      context,
      async () => {
        throw Error("unknown");
      },
      async () => true,
      () => true
    )
  ).toBe(false);
  expect(
    await readFreshSignTicket(
      new SignTicketUiCache(),
      context,
      async () => context,
      async () => {
        throw Error("ticket unknown");
      },
      () => true
    )
  ).toBe(false);
});
