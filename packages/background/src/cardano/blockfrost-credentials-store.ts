import { isUsableProjectIdString, CardanoNetwork } from "@keplr-wallet/cardano";
import { VaultService } from "../vault";

export const BLOCKFROST_CREDENTIALS_VAULT_TYPE = "cardanoBlockfrostCredentials";
export interface BlockfrostCredentialsPayload {
  projectId: string;
  useCustomKey: boolean;
}
export function maskBlockfrostProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  return trimmed.length <= 8
    ? "****"
    : `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}
/** Installation-scoped encrypted records. All lookup+write operations share one FIFO. */
export class BlockfrostCredentialsStore {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(readonly vault: VaultService) {}
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private record(network: CardanoNetwork) {
    const matches = this.vault
      .getVaults(BLOCKFROST_CREDENTIALS_VAULT_TYPE)
      .filter((record) => record.insensitive["network"] === network);
    if (matches.length > 1) throw new Error("blockfrost_credentials_duplicate");
    return matches[0];
  }
  hasPrefs(network: CardanoNetwork): boolean {
    return !!this.record(network);
  }
  getPrefs(network: CardanoNetwork): BlockfrostCredentialsPayload | undefined {
    if (this.vault.isLocked) throw new Error("cardano_wallet_locked");
    const record = this.record(network);
    if (!record) return undefined;
    const data = this.vault.decrypt(record.sensitive);
    if (
      typeof data["projectId"] !== "string" ||
      !isUsableProjectIdString(data["projectId"]) ||
      typeof data["useCustomKey"] !== "boolean"
    )
      throw new Error("blockfrost_credentials_corrupt");
    return {
      projectId: data["projectId"].trim(),
      useCustomKey: data["useCustomKey"],
    };
  }
  private async writePrefs(
    network: CardanoNetwork,
    prefs: BlockfrostCredentialsPayload
  ): Promise<void> {
    if (!isUsableProjectIdString(prefs.projectId))
      throw new Error("blockfrost_invalid_project_id");
    const sensitive = {
      projectId: prefs.projectId.trim(),
      useCustomKey: prefs.useCustomKey,
    };
    const record = this.record(network);
    if (record)
      await this.vault.upsertSensitiveToVault(
        BLOCKFROST_CREDENTIALS_VAULT_TYPE,
        record.id,
        sensitive
      );
    else
      await this.vault.addVault(
        BLOCKFROST_CREDENTIALS_VAULT_TYPE,
        { network },
        sensitive
      );
  }
  private async deletePrefs(network: CardanoNetwork): Promise<void> {
    const record = this.record(network);
    if (record)
      await this.vault.removeVault(
        BLOCKFROST_CREDENTIALS_VAULT_TYPE,
        record.id
      );
  }
  async updatePrefs(
    network: CardanoNetwork,
    prefs: BlockfrostCredentialsPayload | undefined,
    assertCurrent: () => void = () => undefined,
    acknowledged: () => void = () => undefined,
    failed: (error: unknown) => void = () => undefined
  ): Promise<void> {
    await this.exclusive(async () => {
      assertCurrent();
      try {
        if (prefs) await this.writePrefs(network, prefs);
        else await this.deletePrefs(network);
      } catch (error) {
        failed(error);
        throw error;
      }
      acknowledged();
    });
  }
  savePrefs(
    network: CardanoNetwork,
    prefs: BlockfrostCredentialsPayload
  ): Promise<void> {
    return this.updatePrefs(network, prefs);
  }
  clearPrefs(network: CardanoNetwork): Promise<void> {
    return this.updatePrefs(network, undefined);
  }
}
