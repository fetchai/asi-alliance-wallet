import {
  readFreshSignTicket,
  requireTwoFreshSignTickets,
} from "./sign-switch-cta";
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
it("ordered authority then ticket, reread authority on false", async () => {
  const order: string[] = [];
  expect(
    await readFreshSignTicket(
      new SignTicketUiCache(),
      context,
      async () => {
        order.push("authority");
        return context;
      },
      async () => {
        order.push("ticket");
        return false;
      },
      () => true
    )
  ).toBe(false);
  expect(order).toEqual(["authority", "ticket", "authority"]);
});
it("two fresh reads required, sticky true cannot bypass first false", async () => {
  const read = jest
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await expect(requireTwoFreshSignTickets(read, () => true)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
  const first = jest.fn(async () => false);
  await expect(requireTwoFreshSignTickets(first, () => true)).rejects.toThrow();
  expect(first).toHaveBeenCalledTimes(1);
});
it("same-owner two fresh positive; replacement after await blocks", async () => {
  const read = jest.fn(async () => true);
  await requireTwoFreshSignTickets(read, () => true);
  expect(read).toHaveBeenCalledTimes(2);
  let current = true;
  await expect(
    requireTwoFreshSignTickets(
      async () => {
        current = false;
        return true;
      },
      () => current
    )
  ).rejects.toThrow();
});
it.each([
  "bootId",
  "vaultId",
  "accountIndex",
  "identityRevision",
  "vaultSessionEpoch",
])("stamp field %s drift refuses before ticket", async (field) => {
  const owner = {
    ...context.owner,
    [field]: field === "bootId" || field === "vaultId" ? "changed" : 7,
  };
  const ticket = jest.fn(async () => true);
  expect(
    await readFreshSignTicket(
      new SignTicketUiCache(),
      context,
      async () => ({ ...context, owner }),
      ticket,
      () => true
    )
  ).toBe(false);
  expect(ticket).not.toHaveBeenCalled();
});
