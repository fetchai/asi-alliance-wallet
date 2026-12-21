import React, { FunctionComponent, useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { useStore } from "stores/index";
import { SignModal } from "modals/sign";
// The SignModal close path binds only the interaction the provider
// currently displays (never a replacement, never an unrelated request).
import { rejectDisplayedSignRequest } from "modals/sign/sign-approval-binding";
import { LedgerGranterModal } from "modals/ledger";
import { WalletConnectApprovalModal } from "modals/wallet-connect-approval";
import { WCMessageRequester } from "stores/wallet-connect/msg-requester";
import { WCGoBackToBrowserModal } from "modals/wc-go-back-to-browser";
import { BackHandler, Platform } from "react-native";
import { NetworkErrorModal } from "modals/network";
import { useNetInfo } from "@react-native-community/netinfo";
import { LoadingScreenModal } from "providers/loading-screen/modal";

export const InteractionModalsProvider: FunctionComponent<React.PropsWithChildren> =
  observer(({ children }) => {
    const {
      keyRingStore,
      ledgerInitStore,
      permissionStore,
      signInteractionStore,
      walletConnectStore,
    } = useStore();

    const netInfo = useNetInfo();

    // The interaction id this provider renders into the SignModal right now;
    // closing binds exactly this id (guarded in the binding helper).
    const displayedSignInteractionId = signInteractionStore.waitingData?.id;

    const [openNetworkModel, setIsNetworkModel] = useState(false);

    useEffect(() => {
      const networkIsConnected =
        typeof netInfo.isConnected !== "boolean" || netInfo.isConnected;
      setIsNetworkModel(!networkIsConnected);
    }, [netInfo.isConnected]);

    useEffect(() => {
      if (walletConnectStore.needGoBackToBrowser && Platform.OS === "android") {
        BackHandler.exitApp();
      }
    }, [walletConnectStore.needGoBackToBrowser]);

    useEffect(() => {
      for (const data of permissionStore.waitingPermissionDatas) {
        // Currently, there is no modal to permit the permission of external apps.
        // All apps should be embedded explicitly.
        // If such apps need the permissions, add these origins to the privileged origins.
        if (
          data.data.origins.length !== 1 ||
          !WCMessageRequester.isVirtualSessionURL(data.data.origins[0])
        ) {
          void permissionStore.rejectPermissionWithProceedNext(
            data.id,
            () => undefined
          );
        }
      }
    }, [permissionStore, permissionStore.waitingPermissionDatas]);

    return (
      <React.Fragment>
        {/*
         When the wallet connect client from the deep link is creating, show the loading indicator.
         The user should be able to type password to unlock or create the account if there is no account.
         So, we shouldn't show the loading indicator if the keyring is not unlocked.
         */}
        {keyRingStore.status === "unlocked" && (
          <LoadingScreenModal
            isOpen={walletConnectStore.isPendingClientFromDeepLink}
          />
        )}
        {walletConnectStore.needGoBackToBrowser && Platform.OS === "ios" ? (
          <WCGoBackToBrowserModal
            isOpen={walletConnectStore.needGoBackToBrowser}
            close={() => {
              walletConnectStore.clearNeedGoBackToBrowser();
            }}
          />
        ) : null}
        {/*unlockInteractionExists ? (
          <UnlockModal
            isOpen={true}
            close={() => {
              // noop
              // Can't close without unlocking.
            }}
          />
        ) : null*/}
        {permissionStore.waitingPermissionDatas.map((data) => {
          if (data.data.origins.length === 1) {
            if (
              WCMessageRequester.isVirtualSessionURL(data.data.origins[0]) &&
              walletConnectStore.getSession(
                WCMessageRequester.getSessionIdFromVirtualURL(
                  data.data.origins[0]
                )
              )
            ) {
              return (
                <WalletConnectApprovalModal
                  key={data.id}
                  isOpen={true}
                  close={() => {
                    void permissionStore.rejectPermissionWithProceedNext(
                      data.id,
                      () => undefined
                    );
                  }}
                  id={data.id}
                  data={data.data}
                />
              );
            }
          }

          return null;
        })}
        <SignModal
          isOpen={
            signInteractionStore.waitingData !== undefined &&
            !ledgerInitStore.isInitNeeded
          }
          close={() => {
            // Reject ONLY the interaction displayed when this close
            // was rendered. A replacement that appeared meanwhile keeps its
            // ticket, and no unrelated sign request is rejected wholesale.
            void rejectDisplayedSignRequest(
              signInteractionStore,
              displayedSignInteractionId
            );
          }}
        />
        {ledgerInitStore.isInitNeeded && (
          <LedgerGranterModal
            isOpen={ledgerInitStore.isInitNeeded}
            close={() => ledgerInitStore.abortAll()}
          />
        )}
        <NetworkErrorModal
          isOpen={openNetworkModel}
          close={() => {
            setIsNetworkModel(false);
          }}
        />
        {children}
      </React.Fragment>
    );
  });
