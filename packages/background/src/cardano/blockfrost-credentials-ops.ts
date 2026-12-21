import { CardanoNetwork, isUsableProjectIdString } from "@keplr-wallet/cardano";
import { RecoveryRequiredError } from "../vault/persistence";
import { BlockfrostCredentialsRuntime } from "./blockfrost-credentials-runtime";
import {
  BlockfrostCredentialsPayload,
  maskBlockfrostProjectId,
} from "./blockfrost-credentials-store";
import { validateBlockfrostProjectId } from "./blockfrost-credentials-validation";
import { afterBlockfrostCredentialsChanged } from "./blockfrost-credentials-post-save";
import type {
  SetBlockfrostCredentialsMsg,
  ClearBlockfrostCredentialsMsg,
  GetBlockfrostCredentialsResponse,
} from "./messages";

export class BlockfrostCredentialsOperations {
  private readonly requests = new Map<CardanoNetwork, number>();
  constructor(private readonly runtime: BlockfrostCredentialsRuntime) {}
  get(
    chainId: string,
    network: CardanoNetwork
  ): GetBlockfrostCredentialsResponse {
    const store = this.runtime.store;
    this.runtime.registeredNetwork(chainId, network);
    const hasCustomKey = store.hasPrefs(network);
    if (store.vault.isLocked)
      return { locked: true, hasCustomKey, chainId, network };
    try {
      this.runtime.captureVersion(chainId, network);
      const prefs = store.getPrefs(network);
      return {
        locked: false,
        hasCustomKey: !!prefs,
        chainId,
        network,
        useCustomKey: prefs?.useCustomKey ?? false,
        projectId: prefs?.projectId,
        maskedProjectId: prefs
          ? maskBlockfrostProjectId(prefs.projectId)
          : undefined,
      };
    } catch {
      return {
        locked: false,
        hasCustomKey: false,
        chainId,
        network,
        useCustomKey: false,
      };
    }
  }
  private begin(chainId: string, network: CardanoNetwork) {
    const version = this.runtime.captureVersion(chainId, network);
    const request = (this.requests.get(network) ?? 0) + 1;
    this.requests.set(network, request);
    return (sessionDelta = 0) => {
      this.runtime.assertVersion({
        ...version,
        session: version.session + sessionDelta,
      });
      if (request !== this.requests.get(network))
        throw new Error("blockfrost_configuration_revoked");
    };
  }
  async set(msg: SetBlockfrostCredentialsMsg): Promise<void> {
    const assertCurrent = this.begin(msg.chainId, msg.network);
    const store = this.runtime.store;
    const supplied = msg.projectId?.trim();
    if (msg.projectId !== undefined && !isUsableProjectIdString(supplied))
      throw new Error("blockfrost_invalid_project_id");
    let existing: BlockfrostCredentialsPayload | undefined;
    try {
      existing = store.getPrefs(msg.network);
    } catch {
      /* explicit replacement can repair malformed preferences */
    }
    const projectId = supplied ?? existing?.projectId;
    if (msg.useCustomKey && !isUsableProjectIdString(projectId))
      throw new Error("blockfrost_missing_project_id");
    if (
      projectId &&
      ((supplied !== undefined && supplied !== existing?.projectId) ||
        (msg.useCustomKey && !existing?.useCustomKey))
    ) {
      const validation = await validateBlockfrostProjectId(
        projectId,
        msg.network,
        this.runtime.endpoint(msg.chainId)
      );
      assertCurrent();
      if (!validation.ok) {
        if (!validation.requiresConfirmation)
          throw new Error(`blockfrost_validation_${validation.reason}`);
        if (!msg.allowUnverifiedSave)
          throw new Error("blockfrost_credentials_requires_confirmation");
      }
    }
    await this.commit(
      msg.network,
      assertCurrent,
      projectId ? { projectId, useCustomKey: msg.useCustomKey } : undefined
    );
  }
  async clear(msg: ClearBlockfrostCredentialsMsg): Promise<void> {
    const assertCurrent = this.begin(msg.chainId, msg.network);
    await this.commit(msg.network, assertCurrent, undefined);
  }
  private async commit(
    network: CardanoNetwork,
    assertCurrent: (sessionDelta?: number) => void,
    prefs: BlockfrostCredentialsPayload | undefined
  ): Promise<void> {
    const sessionDelta = !prefs && this.runtime.store.hasPrefs(network) ? 1 : 0;
    await this.runtime.store
      .updatePrefs(
        network,
        prefs,
        assertCurrent,
        () => {
          try {
            assertCurrent(sessionDelta);
          } catch {
            // Acknowledged persistence cannot be rolled back. Never publish stale success.
            this.runtime.invalidate(true);
            throw new Error("blockfrost_configuration_revoked_after_commit");
          }
          afterBlockfrostCredentialsChanged(this.runtime, network);
        },
        (error) => {
          if (
            error instanceof RecoveryRequiredError ||
            (typeof error === "object" &&
              error !== null &&
              "committed" in error &&
              error.committed === true)
          )
            this.runtime.invalidate(true);
        }
      )
      .catch(() => {
        throw new Error("blockfrost_credentials_save_failed");
      });
  }
}
