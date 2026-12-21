import * as cardano from "@keplr-wallet/cardano";
jest.mock("@keplr-wallet/cardano", () => ({
  ...jest.requireActual("@keplr-wallet/cardano"),
  resetBlockfrostRateLimitTelemetry: jest.fn(),
}));
import { afterBlockfrostCredentialsChanged } from "./blockfrost-credentials-post-save";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
it("post-save invalidates synchronously without eager reinitialization or another persistence write", () => {
  const invalidate = jest.fn();
  afterBlockfrostCredentialsChanged(
    { invalidate } as unknown as BlockfrostCredentialsRuntime,
    "preview"
  );
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(cardano.resetBlockfrostRateLimitTelemetry).toHaveBeenCalledWith(
    "Preview"
  );
});
