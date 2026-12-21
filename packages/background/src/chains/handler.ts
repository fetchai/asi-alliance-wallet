import {
  Env,
  Handler,
  InternalHandler,
  KeplrError,
  Message,
} from "@keplr-wallet/router";
import { ChainsService } from "./service";
import {
  GetChainInfosWithCoreTypesMsg,
  GetChainInfosWithoutEndpointsMsg,
  RemoveSuggestedChainInfoMsg,
  SuggestChainInfoMsg,
  NeedSuggestChainInfoInteractionMsg,
  SetChainEndpointsMsg,
  ClearChainEndpointsMsg,
  GetChainOriginalEndpointsMsg,
  ClearAllSuggestedChainInfosMsg,
  ClearAllChainEndpointsMsg,
  GetChainInfoWithoutEndpointsMsg,
  PingMsg,
  SwitchNetworkByChainIdMsg,
  SetSelectedChainMsg,
  GetNetworkMsg,
  GetNetworkProjectionMsg,
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  SignSwitchOwnerStamp,
  sameSignSwitchOwner,
  validateSignSwitchOwner,
  SelectSelectedChainMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
} from "./messages";
import { ChainInfo } from "@keplr-wallet/types";
import { getBasicAccessPermissionType, PermissionService } from "../permission";
import { PermissionInteractiveService } from "../permission-interactive";

type Writeable<T> = { -readonly [P in keyof T]: T[P] };

export const getHandler: (
  chainsService: ChainsService,
  permissionService: PermissionService,
  permissionInteractiveService: PermissionInteractiveService,
  readSignSwitchOwner?: () => SignSwitchOwnerStamp
) => Handler = (
  chainsService,
  permissionService,
  permissionInteractiveService,
  readSignSwitchOwner
) => {
  return (env: Env, msg: Message<unknown>) => {
    switch (msg.constructor) {
      case PingMsg:
        return {};
      case GetChainInfosWithCoreTypesMsg:
        return handleGetInfosWithCoreTypesMsg(
          chainsService,
          permissionInteractiveService
        )(env, msg as GetChainInfosWithCoreTypesMsg);
      case GetSignSwitchContextMsg:
      case SelectSelectedChainIfCurrentMsg: {
        if (!env.isInternalMsg || !readSignSwitchOwner)
          throw Error("Sign switch context unavailable");
        const read = () => {
          const owner = readSignSwitchOwner();
          validateSignSwitchOwner(owner);
          return { ...owner };
        };
        if (msg instanceof GetSignSwitchContextMsg) {
          const owner = read();
          return chainsService.getNetworkProjection().then(({ selection }) => {
            if (!sameSignSwitchOwner(owner, read()))
              throw Error("Sign switch owner changed");
            return { selection, owner };
          });
        }
        const command = msg as SelectSelectedChainIfCurrentMsg;
        command.validateBasic();
        const guard = () => {
          if (!sameSignSwitchOwner(command.expectedOwner, read()))
            throw Error("Sign switch owner changed");
        };
        return chainsService
          .selectSignSwitchIfCurrent(
            command.chainId,
            command.expectedSelection,
            guard,
            command.mode,
            command.expectedTicket
          )
          .then((selection) => {
            if (!selection) return { status: "not_current" as const };
            try {
              guard();
              if (
                command.mode === "compensate" &&
                (!command.expectedTicket ||
                  !chainsService.hasSignSwitchTicket(command.expectedTicket))
              )
                throw Error("Sign switch ticket changed");
              return { status: "selected" as const, selection, owner: read() };
            } catch {
              return { status: "selected_context_revoked" as const, selection };
            }
          });
      }
      case GetNetworkProjectionMsg:
        return chainsService.getNetworkProjection();
      case SelectSelectedChainMsg: {
        const { chainId, expectedSelection } = msg as SelectSelectedChainMsg;
        return expectedSelection
          ? chainsService.selectRegisteredChainIfCurrent(
              chainId,
              expectedSelection
            )
          : chainsService.selectChainWithAck(chainId);
      }
      case IssueSignSwitchTicketMsg: {
        const ticket = msg as IssueSignSwitchTicketMsg;
        return chainsService.issueSignSwitchTicket(
          ticket.interactionId,
          ticket.chainId
        );
      }
      case GetSignSwitchTicketValidMsg: {
        const ticket = msg as GetSignSwitchTicketValidMsg;
        return chainsService
          .isSignSwitchTicketValid(ticket.interactionId, ticket.expectedChainId)
          .then((valid) => ({ valid }));
      }
      case ClearSignSwitchTicketMsg:
        return chainsService.clearSignSwitchTicket(
          (msg as ClearSignSwitchTicketMsg).interactionId
        );
      case SetSelectedChainMsg:
        return handleSetSelectedChainMsg(chainsService)(
          env,
          msg as SetSelectedChainMsg
        );
      case GetChainInfosWithoutEndpointsMsg:
        return handleGetChainInfosWithoutEndpointsMsg(
          chainsService,
          permissionInteractiveService
        )(env, msg as GetChainInfosWithoutEndpointsMsg);
      case GetChainInfoWithoutEndpointsMsg:
        return handleGetChainInfoWithoutEndpointsMsg(
          chainsService,
          permissionInteractiveService
        )(env, msg as GetChainInfoWithoutEndpointsMsg);
      case SuggestChainInfoMsg:
        return handleSuggestChainInfoMsg(
          chainsService,
          permissionService,
          permissionInteractiveService
        )(env, msg as SuggestChainInfoMsg);
      case NeedSuggestChainInfoInteractionMsg:
        return handleNeedSuggestChainInfoInteractionMsg(chainsService)(
          env,
          msg as NeedSuggestChainInfoInteractionMsg
        );
      case RemoveSuggestedChainInfoMsg:
        return handleRemoveSuggestedChainInfoMsg(chainsService)(
          env,
          msg as RemoveSuggestedChainInfoMsg
        );
      case SetChainEndpointsMsg:
        return handleSetChainEndpointsMsg(chainsService)(
          env,
          msg as SetChainEndpointsMsg
        );
      case ClearChainEndpointsMsg:
        return handleClearChainEndpointsMsg(chainsService)(
          env,
          msg as ClearChainEndpointsMsg
        );
      case SwitchNetworkByChainIdMsg:
        return handleSwitchNetworkByChainId(chainsService, permissionService)(
          env,
          msg as SwitchNetworkByChainIdMsg
        );
      case GetChainOriginalEndpointsMsg:
        return handleGetChainOriginalEndpointsMsg(chainsService)(
          env,
          msg as GetChainOriginalEndpointsMsg
        );
      case ClearAllSuggestedChainInfosMsg:
        return handleClearAllSuggestedChainInfosMsg(chainsService)(
          env,
          msg as ClearAllSuggestedChainInfosMsg
        );
      case ClearAllChainEndpointsMsg:
        return handleClearAllChainEndpointsMsg(chainsService)(
          env,
          msg as ClearAllChainEndpointsMsg
        );
      case GetNetworkMsg:
        return handleGetNetworkMsg(chainsService)(env, msg as GetNetworkMsg);
      default:
        throw new KeplrError("chains", 110, "Unknown msg type");
    }
  };
};

const handleGetInfosWithCoreTypesMsg: (
  service: ChainsService,
  permissionInteractiveService: PermissionInteractiveService
) => InternalHandler<GetChainInfosWithCoreTypesMsg> = (
  service,
  permissionInteractiveService
) => {
  return async (env, msg) => {
    await permissionInteractiveService.checkOrGrantGetChainInfosWithoutEndpointsPermission(
      env,
      msg.origin
    );
    return {
      chainInfos: service.getChainInfosWithCoreTypes(),
      modulrChainInfos: service.getModularChainInfos(),
    };
  };
};

const handleSetSelectedChainMsg: (
  service: ChainsService
) => InternalHandler<SetSelectedChainMsg> = (service) => {
  return async (_, msg) => {
    await service.setSelectedChain(msg.chainId);
  };
};

const handleSwitchNetworkByChainId: (
  service: ChainsService,
  permissionService: PermissionService
) => InternalHandler<SwitchNetworkByChainIdMsg> = (
  service,
  permissionService
) => {
  return async (env, msg) => {
    await service.switchChainByChainId(
      env,
      msg.chainId,
      msg.origin,
      permissionService
    );
  };
};

const handleGetChainInfosWithoutEndpointsMsg: (
  service: ChainsService,
  permissionInteractiveService: PermissionInteractiveService
) => InternalHandler<GetChainInfosWithoutEndpointsMsg> = (
  service,
  permissionInteractiveService
) => {
  return async (env, msg) => {
    await permissionInteractiveService.checkOrGrantGetChainInfosWithoutEndpointsPermission(
      env,
      msg.origin
    );

    const chainInfos = service.getChainInfosWithoutEndpoints();
    return {
      chainInfos,
    };
  };
};

const handleGetChainInfoWithoutEndpointsMsg: (
  service: ChainsService,
  permissionInteractiveService: PermissionInteractiveService
) => InternalHandler<GetChainInfoWithoutEndpointsMsg> = (
  service,
  permissionInteractiveService
) => {
  return async (env, msg) => {
    await permissionInteractiveService.ensureEnabled(
      env,
      [msg.chainId],
      msg.origin
    );

    const chainInfo = service.getChainInfoWithoutEndpoints(msg.chainId);

    return {
      chainInfo,
    };
  };
};

const handleSuggestChainInfoMsg: (
  chainsService: ChainsService,
  permissionService: PermissionService,
  permissionInteractiveService: PermissionInteractiveService
) => InternalHandler<SuggestChainInfoMsg> = (
  chainsService,
  permissionService,
  permissionInteractiveService
) => {
  return async (env, msg) => {
    if (chainsService.getChainInfo(msg.chainInfo.chainId) != null) {
      // If suggested chain info is already registered, just return.
      return;
    }

    await permissionInteractiveService.ensureKeyRingNotEmpty(env);

    const chainInfo = msg.chainInfo as Writeable<ChainInfo>;
    chainInfo.beta = true;

    await chainsService.suggestChainInfo(env, chainInfo, msg.origin);

    permissionService.addPermission(
      [chainInfo.chainId],
      getBasicAccessPermissionType(),
      [msg.origin]
    );
  };
};

const handleNeedSuggestChainInfoInteractionMsg: (
  chainsService: ChainsService
) => InternalHandler<NeedSuggestChainInfoInteractionMsg> = (chainsService) => {
  return async (_env, msg) => {
    if (chainsService.getChainInfo(msg.chainInfo.chainId) != null) {
      // If suggested chain info is already registered, just return.
      return false;
    }

    return chainsService.needSuggestChainInfoInteraction(msg.origin);
  };
};

const handleRemoveSuggestedChainInfoMsg: (
  service: ChainsService
) => InternalHandler<RemoveSuggestedChainInfoMsg> = (service) => {
  return async (_, msg) => {
    await service.removeSuggestedChainInfo(msg.chainId);
    return {
      chainInfos: service.getChainInfosWithCoreTypes(),
      modularChainInfos: service.getModularChainInfos(),
    };
  };
};

const handleSetChainEndpointsMsg: (
  service: ChainsService
) => InternalHandler<SetChainEndpointsMsg> = (service) => {
  return async (_, msg) => {
    await service.setEndpoint(msg.chainId, {
      rpc: msg.rpc,
      rest: msg.rest,
      evmRpc: msg.evmRpc,
    });
    return {
      chainInfos: service.getChainInfosWithCoreTypes(),
      modularChainInfos: service.getModularChainInfos(),
    };
  };
};

const handleClearChainEndpointsMsg: (
  service: ChainsService
) => InternalHandler<ClearChainEndpointsMsg> = (service) => {
  return async (_, msg) => {
    await service.clearEndpoint(msg.chainId);
    return {
      chainInfos: service.getChainInfosWithCoreTypes(),
      modularChainInfos: service.getModularChainInfos(),
    };
  };
};

const handleGetChainOriginalEndpointsMsg: (
  service: ChainsService
) => InternalHandler<GetChainOriginalEndpointsMsg> = (service) => {
  return (_, msg) => {
    return service.getOriginalEndpoint(msg.chainId);
  };
};

const handleClearAllSuggestedChainInfosMsg: (
  service: ChainsService
) => InternalHandler<ClearAllSuggestedChainInfosMsg> = (service) => {
  return () => {
    return service.clearAllSuggestedChainInfos();
  };
};

const handleClearAllChainEndpointsMsg: (
  service: ChainsService
) => InternalHandler<ClearAllChainEndpointsMsg> = (service) => {
  return () => {
    return service.clearAllEndpoints();
  };
};

const handleGetNetworkMsg: (
  service: ChainsService
) => InternalHandler<GetNetworkMsg> = (service) => {
  return async () => {
    const chainId = await service.getSelectedChain();
    const chainInfo = await service.getChainInfoWithCoreTypes(chainId);
    return chainInfo;
  };
};
