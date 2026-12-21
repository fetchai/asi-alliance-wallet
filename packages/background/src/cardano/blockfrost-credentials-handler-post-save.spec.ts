import { afterBlockfrostCredentialsChanged } from "./blockfrost-credentials-post-save";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
import { BlockfrostCredentialsStore } from "./blockfrost-credentials-store";
import { ChainsService } from "../chains/service";
import { VaultService } from "../vault";
it("acknowledged mutation remains acknowledged when cleanup fails; all listeners still revoke", () => {
  const runtime = new BlockfrostCredentialsRuntime(
    {} as BlockfrostCredentialsStore,
    {} as ChainsService,
    {} as VaultService
  );
  runtime.subscribeInvalidation(() => {
    throw new Error("private provider detail");
  });
  const revoke = jest.fn(),
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  runtime.subscribeInvalidation(revoke);
  try {
    expect(() =>
      afterBlockfrostCredentialsChanged(runtime, "preview")
    ).not.toThrow();
    expect(runtime.generation).toBe(1);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      "private provider detail"
    );
  } finally {
    warn.mockRestore();
  }
});
