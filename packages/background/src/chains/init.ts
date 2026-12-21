import { Router } from "@keplr-wallet/router";
import {
  PingMsg,
  GetChainInfosWithCoreTypesMsg,
  SuggestChainInfoMsg,
  RemoveSuggestedChainInfoMsg,
  GetChainInfosWithoutEndpointsMsg,
  SetChainEndpointsMsg,
  ClearChainEndpointsMsg,
  GetChainOriginalEndpointsMsg,
  ClearAllSuggestedChainInfosMsg,
  ClearAllChainEndpointsMsg,
  GetChainInfoWithoutEndpointsMsg,
  NeedSuggestChainInfoInteractionMsg,
  SwitchNetworkByChainIdMsg,
  SetSelectedChainMsg,
  GetNetworkMsg,
  GetNetworkProjectionMsg,
  GetSignSwitchContextMsg,
  SelectSelectedChainIfCurrentMsg,
  SignSwitchOwnerStamp,
  SelectSelectedChainMsg,
  IssueSignSwitchTicketMsg,
  GetSignSwitchTicketValidMsg,
  ClearSignSwitchTicketMsg,
} from "./messages";
import { ROUTE } from "./constants";
import { getHandler } from "./handler";
import { ChainsService } from "./service";
import { PermissionService } from "../permission";
import { PermissionInteractiveService } from "../permission-interactive";

export function init(
  router: Router,
  chainService: ChainsService,
  permissionService: PermissionService,
  permissionInteractiveService: PermissionInteractiveService,
  readSignSwitchOwner?: () => SignSwitchOwnerStamp
): void {
  router.registerMessage(PingMsg);
  router.registerMessage(GetChainInfosWithCoreTypesMsg);
  router.registerMessage(GetChainInfosWithoutEndpointsMsg);
  router.registerMessage(GetChainInfoWithoutEndpointsMsg);
  router.registerMessage(SuggestChainInfoMsg);
  router.registerMessage(NeedSuggestChainInfoInteractionMsg);
  router.registerMessage(RemoveSuggestedChainInfoMsg);
  router.registerMessage(SetChainEndpointsMsg);
  router.registerMessage(ClearChainEndpointsMsg);
  router.registerMessage(GetChainOriginalEndpointsMsg);
  router.registerMessage(ClearAllSuggestedChainInfosMsg);
  router.registerMessage(ClearAllChainEndpointsMsg);
  router.registerMessage(SwitchNetworkByChainIdMsg);
  router.registerMessage(SetSelectedChainMsg);
  router.registerMessage(GetNetworkMsg);
  router.registerMessage(GetNetworkProjectionMsg);
  router.registerMessage(GetSignSwitchContextMsg);
  router.registerMessage(SelectSelectedChainIfCurrentMsg);
  router.registerMessage(SelectSelectedChainMsg);
  router.registerMessage(IssueSignSwitchTicketMsg);
  router.registerMessage(GetSignSwitchTicketValidMsg);
  router.registerMessage(ClearSignSwitchTicketMsg);
  router.addHandler(
    ROUTE,
    getHandler(
      chainService,
      permissionService,
      permissionInteractiveService,
      readSignSwitchOwner
    )
  );
}
