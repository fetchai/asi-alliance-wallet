import React, { FunctionComponent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { FormattedMessage } from "react-intl";
import { useInteractionInfo } from "@keplr-wallet/hooks";
import { AccountSwitchResult } from "@keplr-wallet/stores-core";
import { observer } from "mobx-react-lite";
import { EmptyLayout } from "@layouts/empty-layout";
import { ButtonV2 } from "@components-v2/buttons/button";
import { messageAndGroupListenerUnsubscribe } from "@graphQL/messages-api";
import { handleExternalInteractionWithNoProceedNext } from "@utils/side-panel";
import { useStore } from "../../stores";
import { reconcileFailedAccountSwitch } from "../../utils/approve-switch-rollback";
import style from "./style.module.scss";

export const ApproveSwitchAccountByAddressPage: FunctionComponent = observer(
  () => {
    const {
      accountSwitchStore,
      keyRingStore,
      chainStore,
      analyticsStore,
      chatStore,
      proposalStore,
    } = useStore();
    const [request, setRequest] = useState(
      () => accountSwitchStore.waitingSuggestedAccount
    );
    const captured = useRef(request);
    captured.current = request;
    const [active, setActive] = useState(false);
    const [error, setError] = useState("");
    const [completion, setCompletion] = useState<AccountSwitchResult>();
    const navigate = useNavigate();
    const interactionInfo = useInteractionInfo(() => {
      if (captured.current)
        void accountSwitchStore.reject(captured.current).catch(() => undefined);
    });
    useEffect(() => {
      if (!request && accountSwitchStore.waitingSuggestedAccount)
        setRequest(accountSwitchStore.waitingSuggestedAccount);
    }, [request, accountSwitchStore.waitingSuggestedAccount]);
    useEffect(() => {
      let current = true;
      setActive(false);
      if (request && !completion && !error && !accountSwitchStore.isLoading)
        void accountSwitchStore.isActive(request).then(
          (value) => {
            if (current) setActive(value);
          },
          () => {
            if (current) setActive(false);
          }
        );
      return () => {
        current = false;
      };
    }, [
      request,
      completion,
      error,
      accountSwitchStore,
      accountSwitchStore.isLoading,
      keyRingStore.status,
      keyRingStore.selectedKeyInfo?.id,
      keyRingStore.keyInfos,
      chainStore.current.chainId,
      chainStore.acceptedRevision,
    ]);

    const close = () => {
      if (interactionInfo.interaction && !interactionInfo.interactionInternal)
        handleExternalInteractionWithNoProceedNext();
      else navigate("/");
    };
    const finish = (result: AccountSwitchResult) => {
      setCompletion(result);
      if (result.projection !== "applied") return;
      analyticsStore.logEvent("change_wallet_click");
      chatStore.userDetailsStore.resetUser();
      proposalStore.resetProposals();
      chatStore.messagesStore.resetChatList();
      chatStore.messagesStore.setIsChatSubscriptionActive(false);
      messageAndGroupListenerUnsubscribe();
      close();
    };
    if (!request) return null;
    return (
      <EmptyLayout className={style["emptyLayout"]} style={{ height: "100%" }}>
        <div className={style["container"]}>
          <div className={style["content"]}>
            <h1 className={style["header"]}>
              <FormattedMessage
                id="account.switch.title"
                values={{ address: request.data.address }}
              />
            </h1>
            <div className={style["paragraph"]}>
              <FormattedMessage
                id="account.switch.paragraph"
                values={{
                  host: request.data.origin,
                  address: request.data.address,
                  b: (...chunks: any) => <b>{chunks}</b>,
                }}
              />
            </div>
            {error && <p role="alert">{error}</p>}
            {!active && !completion && !accountSwitchStore.isLoading && (
              <p role="status">This account switch is no longer available.</p>
            )}
            {completion?.projection === "pending" && (
              <p role="status">
                Account switched. Refreshing wallet and network details.
              </p>
            )}
          </div>
          <div className={style["buttons"]}>
            <ButtonV2
              text={<FormattedMessage id="chain.suggested.button.reject" />}
              disabled={accountSwitchStore.isLoading || !!completion}
              onClick={async () => {
                try {
                  await accountSwitchStore.reject(request);
                  close();
                } catch {
                  setError("This account switch is no longer available.");
                }
              }}
            />
            {completion ? (
              <ButtonV2
                text="Refresh"
                onClick={async () =>
                  finish(await accountSwitchStore.reconcile(completion))
                }
              />
            ) : (
              <ButtonV2
                variant="dark"
                text={<FormattedMessage id="chain.suggested.button.approve" />}
                disabled={!active || accountSwitchStore.isLoading}
                dataLoading={accountSwitchStore.isLoading}
                onClick={async () => {
                  setError("");
                  try {
                    finish(await accountSwitchStore.approve(request));
                  } catch {
                    await reconcileFailedAccountSwitch({
                      refreshWallet: async () => {
                        await keyRingStore.refreshKeyRingStatus();
                      },
                      refreshNetwork: () => chainStore.syncNetworkProjection(),
                    });
                    setActive(false);
                    setError(
                      "Account switch failed or was revoked. No success was confirmed."
                    );
                  }
                }}
              />
            )}
          </div>
        </div>
      </EmptyLayout>
    );
  }
);
