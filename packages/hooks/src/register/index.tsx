import React, { FunctionComponent, useState } from "react";
// eslint-disable-next-line import/no-extraneous-dependencies
import {
  KeyRingCommandAfterCommitError,
  KeyRingStore,
} from "@keplr-wallet/stores-core";
import {
  action,
  computed,
  flow,
  flowResult,
  makeObservable,
  observable,
} from "mobx";
import { toGenerator } from "@keplr-wallet/common";
import { Mnemonic, RNG } from "@keplr-wallet/crypto";
import { BIP44HDPath, MultiAccounts } from "@keplr-wallet/background";

export type RegisterMode = "create" | "add";

export type RegisterOption = {
  type: string;
  intro: FunctionComponent<{
    registerConfig: RegisterConfig;
  }>;
  page: FunctionComponent<{
    registerConfig: RegisterConfig;
  }>;
};

export class RegisterConfig {
  protected keyRingStore: KeyRingStore;

  // Indicate wether the account is creating or not.
  @observable
  protected _isLoading: boolean = false;

  @observable.shallow
  protected options: RegisterOption[] = [];

  @observable
  protected _type: string = "";

  @observable
  protected _privateKey: string = "";

  @observable
  protected _email: string = "";

  @observable
  protected _isFinalized: boolean = false;

  @observable
  protected _creationNeedsRefresh = false;

  constructor(
    keyRingStore: KeyRingStore,
    options: RegisterOption[],
    protected readonly rng: RNG
  ) {
    this.keyRingStore = keyRingStore;
    makeObservable(this);

    for (const option of options) {
      this.addRegisterOption(option.type, option.intro, option.page);
    }
  }

  @computed
  get mode(): RegisterMode {
    return this.keyRingStore.keyInfos.length === 0 ? "create" : "add";
  }

  get isLoading(): boolean {
    return this._isLoading;
  }

  get creationNeedsRefresh(): boolean {
    return this._creationNeedsRefresh;
  }

  get privateKey(): string {
    return this._privateKey;
  }

  get email(): string {
    return this._email;
  }

  get isFinalized(): boolean {
    return this._isFinalized;
  }

  @action
  addRegisterOption(
    type: string,
    intro: RegisterOption["intro"],
    page: RegisterOption["page"]
  ) {
    this.options.push({
      type,
      intro,
      page,
    });
  }

  @action
  setType(type: string) {
    this._type = type;
  }

  @action
  setPrivateKey(privateKey: string) {
    this._privateKey = privateKey;
  }

  @action
  setEmail(email: string) {
    this._email = email;
  }

  get type(): string {
    return this._type;
  }

  get isIntro(): boolean {
    return this._type === "";
  }

  @action
  clear() {
    this.setType("");
    // Wipe sensitive registration state — the private key must not persist
    // in memory after the user backs out or completes registration.
    this._privateKey = "";
    this._email = "";
  }

  @action
  protected getNextDefaultAccountName(prefix = "account"): string {
    const items = this.keyRingStore.keyInfos;
    if (items.length === 0) {
      return `${prefix}-1`;
    }
    // if any account is deleted in between
    // we still want to increment the account number based on the last account
    const lastName = items[items.length - 1]?.name || "";
    const match = lastName.match(new RegExp(`^${prefix}-(\\d+)$`));
    const lastNum = match ? Number(match[1]) : 0;

    return `${prefix}-${lastNum + 1}`;
  }

  // Create or add the mnemonic account.
  // If the mode is "add", password will be ignored.
  @flow
  *createMnemonic(
    name: string,
    mnemonic: string,
    password: string,
    bip44HDPath: BIP44HDPath,
    meta: Record<string, string> = {},
    selectedNetworks: string[] = []
  ) {
    this._isLoading = true;
    const defaultName = this.getNextDefaultAccountName();

    if (selectedNetworks.length > 0) {
      Object.assign(meta, {
        nameByChain: JSON.stringify(
          Object.fromEntries(
            selectedNetworks.map((id) => [id, name || defaultName]) // only selected networks
          )
        ),
      });
    }

    try {
      const vaultId = yield* toGenerator(
        flowResult(
          this.keyRingStore.newMnemonicKey(
            mnemonic,
            bip44HDPath,
            defaultName,
            password,
            {
              name: defaultName,
              ...meta,
            }
          )
        )
      );
      this._isFinalized = true;
      return vaultId;
    } catch (error) {
      if (error instanceof KeyRingCommandAfterCommitError) {
        this._creationNeedsRefresh = true;
      }
      throw error;
    } finally {
      this._isLoading = false;
    }
  }

  // Create or add the keystone account.
  // If the mode is "add", password will be ignored.
  @flow
  *createKeystone(
    name: string,
    password: string,
    multiAccounts: MultiAccounts
  ) {
    this._isLoading = true;
    try {
      if (this.mode === "create") {
        yield this.keyRingStore.newKeystoneKey(multiAccounts, name, password);
      } else {
        yield this.keyRingStore.newKeystoneKey(multiAccounts, name, password);
      }
      this._isFinalized = true;
    } finally {
      this._isLoading = false;
    }
  }

  // Create or add the ledger account.
  // If the mode is "add", password will be ignored.
  @flow
  *createLedger(
    pubkey: Uint8Array,
    name: string,
    password: string,
    bip44HDPath: BIP44HDPath,
    cosmosLikeApp: string,
    selectedNetworks: string[] = [],
    meta: Record<string, string> = {}
  ) {
    this._isLoading = true;
    const defaultName = this.getNextDefaultAccountName();
    if (selectedNetworks.length > 0) {
      Object.assign(meta, {
        nameByChain: JSON.stringify(
          Object.fromEntries(
            selectedNetworks.map((id) => [id, name || defaultName]) // only selected networks
          )
        ),
      });
    }

    try {
      if (this.mode === "create") {
        yield this.keyRingStore.newLedgerKey(
          pubkey,
          cosmosLikeApp,
          bip44HDPath,
          defaultName,
          password,
          {
            name: defaultName,
            ...meta,
          }
        );
      } else {
        yield this.keyRingStore.newLedgerKey(
          pubkey,
          cosmosLikeApp,
          bip44HDPath,
          defaultName,
          password,
          {
            name: defaultName,
            ...meta,
          }
        );
      }
      this._isFinalized = true;
    } finally {
      this._isLoading = false;
    }
  }

  // Create or add the account based on the private key.
  // If the mode is "add", password will be ignored.
  @flow
  *createPrivateKey(
    name: string,
    privateKey: Uint8Array,
    password: string,
    meta: Record<string, string> = {},
    selectedNetworks: string[] = []
  ) {
    this._isLoading = true;
    const defaultName = this.getNextDefaultAccountName();

    if (selectedNetworks.length > 0) {
      Object.assign(meta, {
        nameByChain: JSON.stringify(
          Object.fromEntries(
            selectedNetworks.map((id) => [id, name || defaultName]) // only selected networks
          )
        ),
      });
    }

    try {
      const vaultId = yield* toGenerator(
        flowResult(
          this.keyRingStore.newPrivateKeyKey(
            privateKey,
            {
              name: defaultName,
              ...meta,
            },
            defaultName,
            password
          )
        )
      );
      this._isFinalized = true;
      return vaultId;
    } catch (error) {
      if (error instanceof KeyRingCommandAfterCommitError) {
        this._creationNeedsRefresh = true;
      }
      throw error;
    } finally {
      this._isLoading = false;
      // The private key was imported into the encrypted vault (or the
      // attempt failed) — wipe the in-memory copy either way.
      this._privateKey = "";
    }
  }

  async generateMnemonic(strenth: number = 128): Promise<string> {
    return await Mnemonic.generateSeed(this.rng, strenth);
  }

  render() {
    return (
      <div>
        {this.isIntro
          ? this.options.map((option) => {
              return (
                <React.Fragment key={option.type}>
                  <option.intro registerConfig={this} />
                </React.Fragment>
              );
            })
          : !this.isFinalized
          ? this.options.map((option) => {
              if (option.type === this.type) {
                return (
                  <React.Fragment key={option.type}>
                    <option.page registerConfig={this} />
                  </React.Fragment>
                );
              }
            })
          : null}
      </div>
    );
  }
}

// CONTRACT: Use with `observer`.
export const useRegisterConfig = (
  keyRingStore: KeyRingStore,
  initialOptions: RegisterOption[],
  rng: RNG = (array) => {
    return Promise.resolve(crypto.getRandomValues(array as Uint8Array)) as any;
  }
) => {
  const [txConfig] = useState(
    () => new RegisterConfig(keyRingStore, initialOptions, rng)
  );

  return txConfig;
};
