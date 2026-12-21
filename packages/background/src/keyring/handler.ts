import {
  Env,
  Handler,
  InternalHandler,
  KeplrError,
  Message,
} from "@keplr-wallet/router";
import {
  GetIsLockedMsg,
  ChangeKeyRingNameMsg,
  DeleteKeyRingMsg,
  FinalizeKeyCoinTypeMsg,
  GetKeyRingStatusMsg,
  GetKeyRingStatusOnlyMsg,
  LockKeyRingMsg,
  NewLedgerKeyMsg,
  NewPrivateKeyKeyMsg,
  AppendLedgerKeyAppMsg,
  InitializeEthereumLedgerKeyMsg,
  AppendLedgerExtendedKeysMsg,
  NewMnemonicKeyMsg,
  SelectKeyRingMsg,
  ShowSensitiveKeyRingDataMsg,
  UnlockKeyRingMsg,
  ChangeUserPasswordMsg,
  ChangeKeyRingNameInteractiveMsg,
  ExportKeyRingDataMsg,
  CheckLegacyKeyRingPasswordMsg,
  NewKeystoneKeyMsg,
  CheckPasswordMsg,
  GetLegacyKeyRingInfosMsg,
  ShowSensitiveLegacyKeyRingDataMsg,
  ExportKeyRingVaultsMsg,
  SearchKeyRingsMsg,
  SwitchAccountMsg,
  DecideAccountSwitchMsg,
  GetAccountSwitchStateMsg,
  EnsureCompatibleAccountNetworkMsg,
} from "./messages";
import {
  KeyRingService,
  KeyRingIdentityPublicationAfterCommitError,
} from "./service";
import {
  VaultOperationRevokedAfterCommitError,
  VaultRemovalCallbacksAfterCommitError,
} from "../vault";
import { KEYRING_COMMITTED_ERROR_MODULE } from "./types";
import type { LedgerService } from "../ledger";

export const getHandler: (
  service: KeyRingService,
  ledgerService?: LedgerService
) => Handler = (service, ledgerService) => {
  return async (env: Env, msg: Message<unknown>) => {
    try {
      switch (msg.constructor) {
        case GetIsLockedMsg:
          return await handleGetIsLockedMsg(service)(
            env,
            msg as GetIsLockedMsg
          );
        case GetKeyRingStatusMsg:
          return await handleGetKeyRingStatusMsg(service)(
            env,
            msg as GetKeyRingStatusMsg
          );
        case GetKeyRingStatusOnlyMsg:
          return await handleGetKeyRingStatusOnlyMsg(service)(
            env,
            msg as GetKeyRingStatusOnlyMsg
          );
        case SelectKeyRingMsg:
          return await handleSelectKeyRingMsg(service)(
            env,
            msg as SelectKeyRingMsg
          );
        case LockKeyRingMsg:
          return await handleLockKeyRingMsg(service)(
            env,
            msg as LockKeyRingMsg
          );
        case UnlockKeyRingMsg:
          return await handleUnlockKeyRingMsg(service)(
            env,
            msg as UnlockKeyRingMsg
          );
        case FinalizeKeyCoinTypeMsg:
          return await handleFinalizeKeyCoinTypeMsg(service)(
            env,
            msg as FinalizeKeyCoinTypeMsg
          );
        case EnsureCompatibleAccountNetworkMsg: {
          const repair = msg as EnsureCompatibleAccountNetworkMsg;
          return await service.ensureCompatibleAccountNetwork(
            repair.vaultId,
            repair.chainId,
            repair.networkRevision
          );
        }
        case GetAccountSwitchStateMsg: {
          const query = msg as GetAccountSwitchStateMsg;
          return await service.getAccountSwitchState(
            query.interactionId,
            query.operationId
          );
        }
        case DecideAccountSwitchMsg: {
          const decision = msg as DecideAccountSwitchMsg;
          return await service.decideAccountSwitch(
            decision.interactionId,
            decision.operationId,
            decision.approve
          );
        }
        case SwitchAccountMsg:
          return await handleSwitchAccountMsg(service)(
            env,
            msg as SwitchAccountMsg
          );
        case NewMnemonicKeyMsg:
          return await handleNewMnemonicKeyMsg(service)(
            env,
            msg as NewMnemonicKeyMsg
          );
        case NewLedgerKeyMsg:
          return await handleNewLedgerKeyMsg(service)(
            env,
            msg as NewLedgerKeyMsg
          );
        case NewKeystoneKeyMsg:
          return await handleNewKeystoneKeyMsg(service)(
            env,
            msg as NewKeystoneKeyMsg
          );
        case NewPrivateKeyKeyMsg:
          return await handleNewPrivateKeyKeyMsg(service)(
            env,
            msg as NewPrivateKeyKeyMsg
          );
        case InitializeEthereumLedgerKeyMsg: {
          if (!env.isInternalMsg || !ledgerService)
            throw new Error("Internal Ethereum Ledger initialization required");
          const { vaultId, selection } = msg as InitializeEthereumLedgerKeyMsg;
          return await service.initializeEthereumLedgerKey(
            env,
            vaultId,
            selection,
            ledgerService
          );
        }
        case AppendLedgerKeyAppMsg:
          return await handleAppendLedgerKeyAppMsg(service)(
            env,
            msg as AppendLedgerKeyAppMsg
          );
        case AppendLedgerExtendedKeysMsg:
          return await handleAppendLedgerExtendedKeysMsg(service)(
            env,
            msg as AppendLedgerExtendedKeysMsg
          );
        case ChangeKeyRingNameMsg:
          return await handleChangeKeyRingNameMsg(service)(
            env,
            msg as ChangeKeyRingNameMsg
          );
        case DeleteKeyRingMsg:
          return await handleDeleteKeyRingMsg(service)(
            env,
            msg as DeleteKeyRingMsg
          );
        case ShowSensitiveKeyRingDataMsg:
          return await handleShowSensitiveKeyRingDataMsg(service)(
            env,
            msg as ShowSensitiveKeyRingDataMsg
          );
        case ChangeUserPasswordMsg:
          return await handleChangeUserPasswordMsg(service)(
            env,
            msg as ChangeUserPasswordMsg
          );
        case ChangeKeyRingNameInteractiveMsg:
          return await handleChangeKeyRingNameInteractiveMsg(service)(
            env,
            msg as ChangeKeyRingNameInteractiveMsg
          );
        case ExportKeyRingDataMsg:
          return await handleExportKeyRingDatasMsg(service)(
            env,
            msg as ExportKeyRingDataMsg
          );
        case CheckLegacyKeyRingPasswordMsg:
          return await handleCheckLegacyKeyRingPasswordMsg(service)(
            env,
            msg as CheckLegacyKeyRingPasswordMsg
          );
        case GetLegacyKeyRingInfosMsg:
          return await handleGetLegacyKeyRingInfosMsg(service)(
            env,
            msg as GetLegacyKeyRingInfosMsg
          );
        case ShowSensitiveLegacyKeyRingDataMsg:
          return await handleShowSensitiveLegacyKeyRingDataMsg(service)(
            env,
            msg as ShowSensitiveLegacyKeyRingDataMsg
          );
        case CheckPasswordMsg:
          return await handleCheckPasswordMsg(service)(
            env,
            msg as CheckPasswordMsg
          );
        case ExportKeyRingVaultsMsg:
          return await handleExportKeyRingVaultsMsg(service)(
            env,
            msg as ExportKeyRingVaultsMsg
          );
        case SearchKeyRingsMsg:
          return await handleSearchKeyRingsMsg(service)(
            env,
            msg as SearchKeyRingsMsg
          );
        default:
          throw new KeplrError("keyring", 221, "Unknown msg type");
      }
    } catch (error) {
      const identityCommand = [
        SelectKeyRingMsg,
        UnlockKeyRingMsg,
        NewMnemonicKeyMsg,
        NewPrivateKeyKeyMsg,
        NewLedgerKeyMsg,
        InitializeEthereumLedgerKeyMsg,
        NewKeystoneKeyMsg,
        DeleteKeyRingMsg,
      ].some((type) => msg.constructor === type);
      if (
        identityCommand &&
        env.isInternalMsg &&
        (error instanceof VaultOperationRevokedAfterCommitError ||
          error instanceof VaultRemovalCallbacksAfterCommitError ||
          error instanceof KeyRingIdentityPublicationAfterCommitError)
      ) {
        // Existing router envelope preserves module/code. Never send callback causes or secrets.
        throw new KeplrError(
          KEYRING_COMMITTED_ERROR_MODULE,
          error.generation,
          "Wallet state committed; refresh before another operation"
        );
      }
      throw error;
    }
  };
};

const handleSwitchAccountMsg: (
  service: KeyRingService
) => InternalHandler<SwitchAccountMsg> = (service) => {
  return async (env, msg) => {
    await service.switchAccountByAddress(env, msg.address, msg.origin);
  };
};

const handleGetIsLockedMsg: (
  service: KeyRingService
) => InternalHandler<GetIsLockedMsg> = (service) => {
  return () => {
    return service.keyRingStatus === "locked";
  };
};

const handleGetKeyRingStatusMsg: (
  service: KeyRingService
) => InternalHandler<GetKeyRingStatusMsg> = (service) => {
  return (env) => {
    if (!env.isInternalMsg) throw new Error("Internal wallet status required");
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
      needMigration: service.needMigration,
      isMigrating: service.isMigrating,
    };
  };
};

const handleGetKeyRingStatusOnlyMsg: (
  service: KeyRingService
) => InternalHandler<GetKeyRingStatusOnlyMsg> = (service) => {
  return () => {
    return {
      status: service.keyRingStatus,
    };
  };
};

const handleSelectKeyRingMsg: (
  service: KeyRingService
) => InternalHandler<SelectKeyRingMsg> = (service) => {
  return async (_, msg) => {
    await service.selectKeyRing(msg.vaultId);
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleLockKeyRingMsg: (
  service: KeyRingService
) => InternalHandler<LockKeyRingMsg> = (service) => {
  return async () => {
    await service.lockKeyRing();
    return {
      status: service.keyRingStatus,
    };
  };
};

const handleUnlockKeyRingMsg: (
  service: KeyRingService
) => InternalHandler<UnlockKeyRingMsg> = (service) => {
  return async (_env, msg) => {
    await service.unlockKeyRing(msg.password);
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleFinalizeKeyCoinTypeMsg: (
  service: KeyRingService
) => InternalHandler<FinalizeKeyCoinTypeMsg> = (service) => {
  return async (_, msg) => {
    await service.finalizeKeyCoinType(msg.id, msg.chainId, msg.coinType);
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleNewMnemonicKeyMsg: (
  service: KeyRingService
) => InternalHandler<NewMnemonicKeyMsg> = (service) => {
  return async (_, msg) => {
    const vaultId = await service.createMnemonicKeyRing(
      msg.mnemonic,
      msg.bip44HDPath,
      msg.name,
      msg.password,
      msg.meta
    );
    return {
      vaultId,
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleNewLedgerKeyMsg: (
  service: KeyRingService
) => InternalHandler<NewLedgerKeyMsg> = (service) => {
  return async (_, msg) => {
    const vaultId = await service.createLedgerKeyRing(
      msg.pubKey,
      msg.app,
      msg.bip44HDPath,
      msg.name,
      msg.password,
      msg.meta
    );
    return {
      vaultId,
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleNewKeystoneKeyMsg: (
  service: KeyRingService
) => InternalHandler<NewKeystoneKeyMsg> = (service) => {
  return async (_, msg) => {
    const vaultId = await service.createKeystoneKeyRing(
      msg.multiAccounts,
      msg.name,
      msg.password
    );
    return {
      vaultId,
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleNewPrivateKeyKeyMsg: (
  service: KeyRingService
) => InternalHandler<NewPrivateKeyKeyMsg> = (service) => {
  return async (_, msg) => {
    const vaultId = await service.createPrivateKeyKeyRing(
      msg.privateKey,
      msg.meta,
      msg.name,
      msg.password
    );
    return {
      vaultId,
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleAppendLedgerKeyAppMsg: (
  service: KeyRingService
) => InternalHandler<AppendLedgerKeyAppMsg> = (service) => {
  return async (_, msg) => {
    await service.appendLedgerKeyRing(msg.vaultId, msg.pubKey, msg.app);
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleAppendLedgerExtendedKeysMsg: (
  service: KeyRingService
) => InternalHandler<AppendLedgerExtendedKeysMsg> = (service) => {
  return async (_, msg) => {
    await service.appendLedgerExtendedKeyRings(
      msg.vaultId,
      msg.extendedKeys,
      msg.app
    );
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};
const handleChangeKeyRingNameMsg: (
  service: KeyRingService
) => InternalHandler<ChangeKeyRingNameMsg> = (service) => {
  return async (_env, msg) => {
    await service.changeKeyRingName(msg.vaultId, msg.name, msg?.nameByChain);
    return {
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleDeleteKeyRingMsg: (
  service: KeyRingService
) => InternalHandler<DeleteKeyRingMsg> = (service) => {
  return async (_env, msg) => {
    const wasSelected = await service.deleteKeyRing(msg.vaultId, msg.password);
    return {
      wasSelected,
      status: service.keyRingStatus,
      keyInfos: service.getKeyInfos(),
    };
  };
};

const handleShowSensitiveKeyRingDataMsg: (
  service: KeyRingService
) => InternalHandler<ShowSensitiveKeyRingDataMsg> = (service) => {
  return async (_env, msg) => {
    return await service.showSensitiveKeyRingData(msg.vaultId, msg.password);
  };
};

const handleChangeUserPasswordMsg: (
  service: KeyRingService
) => InternalHandler<ChangeUserPasswordMsg> = (service) => {
  return async (_env, msg) => {
    return await service.changeUserPassword(
      msg.prevUserPassword,
      msg.newUserPassword
    );
  };
};

const handleChangeKeyRingNameInteractiveMsg: (
  service: KeyRingService
) => InternalHandler<ChangeKeyRingNameInteractiveMsg> = (service) => {
  return async (env, msg) => {
    await service.ensureUnlockInteractive(env);

    return await service.changeKeyRingNameInteractive(
      env,
      service.selectedVaultId,
      msg.defaultName,
      msg.editable
    );
  };
};

const handleExportKeyRingDatasMsg: (
  service: KeyRingService
) => InternalHandler<ExportKeyRingDataMsg> = (service) => {
  return async (_, msg) => {
    return await service.exportKeyRingData(msg.password);
  };
};

const handleCheckLegacyKeyRingPasswordMsg: (
  service: KeyRingService
) => InternalHandler<CheckLegacyKeyRingPasswordMsg> = (service) => {
  return async (_, msg) => {
    return await service.checkLegacyKeyRingPassword(msg.password);
  };
};

const handleGetLegacyKeyRingInfosMsg: (
  service: KeyRingService
) => InternalHandler<GetLegacyKeyRingInfosMsg> = (service) => {
  return async () => {
    return await service.getLegacyKeyringInfos();
  };
};

const handleShowSensitiveLegacyKeyRingDataMsg: (
  service: KeyRingService
) => InternalHandler<ShowSensitiveLegacyKeyRingDataMsg> = (service) => {
  return async (_, msg) => {
    return await service.showSensitiveLegacyKeyringData(
      msg.index,
      msg.password
    );
  };
};

const handleCheckPasswordMsg: (
  service: KeyRingService
) => InternalHandler<CheckPasswordMsg> = (service) => {
  return async (_, msg) => {
    return await service.checkUserPassword(msg.password);
  };
};

const handleExportKeyRingVaultsMsg: (
  service: KeyRingService
) => InternalHandler<ExportKeyRingVaultsMsg> = (service) => {
  return async (_, msg) => {
    return await service.exportKeyRingVaults(msg.password);
  };
};

const handleSearchKeyRingsMsg: (
  service: KeyRingService
) => InternalHandler<SearchKeyRingsMsg> = (service) => {
  return (_, msg) => {
    return service.searchKeyRings(msg.searchText);
  };
};
