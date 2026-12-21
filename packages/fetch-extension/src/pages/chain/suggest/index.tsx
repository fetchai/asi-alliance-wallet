import React, { FunctionComponent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import style from "./style.module.scss";
import { EmptyLayout } from "@layouts/empty-layout";
import { FormattedMessage } from "react-intl";
import { useInteractionInfo } from "@keplr-wallet/hooks";
import { observer } from "mobx-react-lite";
import { useStore } from "../../../stores";
import { ToolTip } from "@components/tooltip";
import classNames from "classnames";
import { GithubIcon, InformationCircleOutline } from "@components/icon";
import { ButtonV2 } from "@components-v2/buttons/button";
import { useLoadingIndicator } from "@components/loading-indicator";
import { handleExternalInteractionWithNoProceedNext } from "@utils/side-panel";
import { dispatchGlobalEventExceptSelf } from "@utils/global-events";

export const ChainSuggestedPage: FunctionComponent = observer(() => {
  const {
    chainSuggestStore,
    analyticsStore,
    uiConfigStore,
    chainStore,
    keyRingStore,
    permissionStore,
  } = useStore();
  const [updateFromRepoDisabled, setUpdateFromRepoDisabled] = useState(false);
  const [isLoadingPlaceholder, setIsLoadingPlaceholder] = useState(true);
  const [approvalError, setApprovalError] = useState<string>();
  const approvalPending = useRef(false);
  const navigate = useNavigate();
  const loadingIndicator = useLoadingIndicator();

  const interactionInfo = useInteractionInfo(() => {
    chainSuggestStore.rejectAll();
  });

  const waitingData = chainSuggestStore.waitingSuggestedChainInfo;
  const communityChainInfo = chainSuggestStore.waitingSuggestedChainInfo
    ? chainSuggestStore.getCommunityChainInfo(
        chainSuggestStore.waitingSuggestedChainInfo.data.chainInfo.chainId
      )?.chainInfo
    : undefined;

  useEffect(() => {
    if (chainSuggestStore.waitingSuggestedChainInfo) {
      analyticsStore.logEvent("Chain suggested", {
        chainId:
          chainSuggestStore.waitingSuggestedChainInfo.data.chainInfo.chainId,
        chainName:
          chainSuggestStore.waitingSuggestedChainInfo.data.chainInfo.chainName,
        rpc: chainSuggestStore.waitingSuggestedChainInfo.data.chainInfo.rpc,
        rest: chainSuggestStore.waitingSuggestedChainInfo.data.chainInfo.rest,
      });
    }
  }, [analyticsStore, chainSuggestStore.waitingSuggestedChainInfo]);

  const isLoading = waitingData
    ? permissionStore.isObsoleteInteractionApproved(waitingData.id)
    : false;

  useEffect(() => {
    setTimeout(() => {
      setIsLoadingPlaceholder(false);
    }, 1000);
  }, []);

  if (approvalError) {
    return (
      <EmptyLayout style={{ height: "100%" }}>
        <p role="alert">{approvalError}</p>
        <ButtonV2
          text="Continue"
          onClick={() => {
            setApprovalError(undefined);
            if (!chainSuggestStore.proceedAfterApprovalFailure()) navigate("/");
          }}
        />
      </EmptyLayout>
    );
  }

  if (!chainSuggestStore.waitingSuggestedChainInfo) {
    return null;
  }

  return (
    <EmptyLayout style={{ height: "100%" }}>
      {isLoadingPlaceholder ? (
        <div className={style["container"]}>
          <div className={style["content"]}>
            <div className={style["logo"]}>
              <div className={style["imageContainer"]}>
                <div
                  className={classNames(
                    style["skeleton"],
                    style["skeletonImageBackground"]
                  )}
                />
              </div>
              <div className={style["dots"]}>
                <div
                  className={classNames(
                    style["skeletonDot"],
                    style["skeleton"]
                  )}
                />
                <div
                  className={classNames(
                    style["skeletonDot"],
                    style["skeleton"]
                  )}
                />
                <div
                  className={classNames(
                    style["skeletonDot"],
                    style["skeleton"]
                  )}
                />
              </div>
              <div className={style["imageContainer"]}>
                <div
                  className={classNames(
                    style["skeleton"],
                    style["skeletonImageBackground"]
                  )}
                />
              </div>
            </div>

            <h1 className={style["header"]}>Connecting...</h1>

            <div className={style["skeletonTag"]}>
              <div
                className={classNames(
                  style["skeleton"],
                  style["skeletonGithubLink"]
                )}
              />
            </div>

            <div className={classNames(style["skeletonParagraph"])}>
              <div
                className={classNames(
                  style["skeleton"],
                  style["skeletonTitle"]
                )}
              />
              <div
                className={classNames(
                  style["skeleton"],
                  style["skeletonContent"]
                )}
              />
            </div>

            <div className={style["buttons"]}>
              <div
                className={classNames(
                  style["button"],
                  style["skeleton"],
                  style["skeletonButton"]
                )}
              />
              <div
                className={classNames(
                  style["button"],
                  style["skeleton"],
                  style["skeletonButton"]
                )}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className={style["container"]}>
          {updateFromRepoDisabled || !communityChainInfo ? (
            <div className={style["content"]}>
              {communityChainInfo && (
                <img
                  className={style["backButton"]}
                  src={require("@assets/svg/arrow-left.svg")}
                  onClick={() => {
                    setUpdateFromRepoDisabled(false);
                  }}
                />
              )}
              <h1 className={style["header"]}>
                <FormattedMessage
                  id="chain.suggested.title"
                  values={{
                    chainName:
                      chainSuggestStore.waitingSuggestedChainInfo?.data
                        .chainInfo.chainName,
                  }}
                />
              </h1>
              <div className={style["origin"]}>
                <ToolTip
                  tooltip={
                    <div className={style["tooltip"]}>
                      <FormattedMessage id="chain.suggested.tooltip" />
                    </div>
                  }
                  trigger="hover"
                >
                  <div className={style["text"]}>
                    {chainSuggestStore.waitingSuggestedChainInfo?.data.origin}
                  </div>
                </ToolTip>
              </div>
              <div className={style["chainContainer"]}>
                <div className={style["chainInfoContainer"]}>
                  <pre className={style["chainInfo"]}>
                    {JSON.stringify(
                      chainSuggestStore.waitingSuggestedChainInfo.data
                        .chainInfo,
                      undefined,
                      2
                    )}
                  </pre>
                </div>

                {uiConfigStore.isDeveloper && !communityChainInfo && (
                  <div
                    className={classNames(
                      style["developerInfo"],
                      "custom-control custom-checkbox"
                    )}
                  >
                    <input
                      className="custom-control-input"
                      id="use-community-checkbox"
                      type="checkbox"
                      checked={updateFromRepoDisabled}
                      onChange={(e) => {
                        setUpdateFromRepoDisabled(e.target.checked);
                      }}
                    />
                    <label
                      className="custom-control-label"
                      htmlFor="use-community-checkbox"
                      style={{ color: "#323C4A", paddingTop: "1px" }}
                    >
                      <FormattedMessage id="chain.suggested.developer.checkbox" />
                    </label>
                  </div>
                )}

                <div
                  className={classNames(
                    style["approveInfoContainer"],
                    !communityChainInfo ? style["info"] : style["alert"]
                  )}
                >
                  <div className={style["titleContainer"]}>
                    <InformationCircleOutline
                      fill={!communityChainInfo ? "#566172" : "#F0224B"}
                    />
                    <div className={style["text"]}>
                      <FormattedMessage id="chain.suggested.approve-info.title" />
                    </div>
                  </div>
                  <div className={style["content"]}>
                    {!communityChainInfo ? (
                      <FormattedMessage id="chain.suggested.approve-info.content" />
                    ) : (
                      <FormattedMessage id="chain.suggested.approve-alert.content" />
                    )}
                  </div>
                  {!communityChainInfo && (
                    <div className={style["link"]}>
                      <a
                        href={chainSuggestStore.communityChainInfoRepoUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <FormattedMessage id="chain.suggested.approve-info.link" />
                      </a>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className={style["content"]}>
              <div className={style["logo"]}>
                <div className={style["imageContainer"]}>
                  <div className={style["imageBackground"]} />
                  <img
                    className={style["logoImage"]}
                    src={
                      communityChainInfo?.chainSymbolImageUrl ||
                      require("@assets/png/White-black-circle.png")
                    }
                    alt="chain logo"
                  />
                </div>
                <div className={style["dots"]}>
                  <div className={style["dot"]} />
                  <div className={style["dot"]} />
                  <div className={style["dot"]} />
                </div>
                <div className={style["imageContainer"]}>
                  <div className={style["imageBackground"]} />
                  <img
                    className={style["logoImage"]}
                    src={require("@assets/png/White-black-circle.png")}
                    alt="chain logo"
                  />
                </div>
              </div>
              <h1 className={style["header"]}>
                <FormattedMessage
                  id="chain.suggested.title"
                  values={{
                    chainName:
                      chainSuggestStore.waitingSuggestedChainInfo?.data
                        .chainInfo.chainName,
                  }}
                />
              </h1>

              <ToolTip
                tooltip={
                  <div className={style["tooltip"]}>
                    <FormattedMessage id="chain.suggested.tooltip" />
                  </div>
                }
                trigger="hover"
              >
                <div className={style["tag"]}>
                  <a
                    href={chainSuggestStore.getCommunityChainInfoUrl(
                      chainSuggestStore.waitingSuggestedChainInfo?.data
                        .chainInfo.chainId
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <div className={style["item"]}>
                      <FormattedMessage id="chain.suggested.community-driven" />
                      <GithubIcon fill="white" />
                    </div>
                  </a>
                </div>
              </ToolTip>

              <div className={style["paragraph"]}>
                <FormattedMessage
                  id="chain.suggested.paragraph"
                  values={{
                    host: chainSuggestStore.waitingSuggestedChainInfo?.data
                      .origin,
                    chainId:
                      chainSuggestStore.waitingSuggestedChainInfo?.data
                        .chainInfo.chainId,
                    // eslint-disable-next-line react/display-name
                    b: (...chunks: any) => <b>{chunks}</b>,
                  }}
                />
              </div>

              {uiConfigStore.isDeveloper && (
                <div
                  className={style["chainDetailContainer"]}
                  onClick={() => setUpdateFromRepoDisabled(true)}
                >
                  <FormattedMessage id="chain.suggested.add-chain-as-suggested" />
                  <img
                    src={require("../../../public/assets/svg/arrow-right-outline.svg")}
                  />
                </div>
              )}
            </div>
          )}
          <div className={style["buttons"]}>
            <ButtonV2
              styleProps={{
                padding: "10px",
                height: "40px",
                fontSize: "0.9rem",
              }}
              disabled={!chainSuggestStore.waitingSuggestedChainInfo}
              dataLoading={isLoading}
              onClick={async (e: any) => {
                e.preventDefault();
                if (waitingData && !approvalPending.current) {
                  await chainSuggestStore.rejectWithProceedNext(
                    waitingData.id,
                    async (proceedNext) => {
                      if (!proceedNext) {
                        if (
                          interactionInfo.interaction &&
                          !interactionInfo.interactionInternal
                        ) {
                          handleExternalInteractionWithNoProceedNext();
                        } else if (
                          interactionInfo.interaction &&
                          interactionInfo.interactionInternal
                        ) {
                          window.history.length > 1
                            ? navigate(-1)
                            : navigate("/");
                        } else {
                          navigate("/", { replace: true });
                        }
                      }
                    }
                  );
                }
              }}
              text={<FormattedMessage id="chain.suggested.button.reject" />}
            />
            <ButtonV2
              variant="dark"
              styleProps={{
                padding: "10px",
                height: "40px",
                fontSize: "0.9rem",
              }}
              disabled={!chainSuggestStore.waitingSuggestedChainInfo}
              dataLoading={isLoading}
              onClick={async (e: any) => {
                e.preventDefault();
                if (!waitingData || approvalPending.current) return;

                const { chainId } = waitingData.data.chainInfo;
                const ids = [waitingData.id];
                for (const request of chainSuggestStore.waitingSuggestedChainInfos) {
                  if (
                    request.id !== waitingData.id &&
                    request.data.origin === waitingData.data.origin &&
                    request.data.chainInfo.chainId === chainId
                  ) {
                    ids.push(request.id);
                  }
                }

                const chainInfo =
                  communityChainInfo && !updateFromRepoDisabled
                    ? communityChainInfo
                    : waitingData.data.chainInfo;
                approvalPending.current = true;
                loadingIndicator.setIsLoading("chain-suggest-switch", true);
                try {
                  await chainSuggestStore.approveWithProceedNext(
                    ids,
                    { ...chainInfo, updateFromRepoDisabled },
                    async (proceedNext) => {
                      await keyRingStore.refreshKeyRingStatus();
                      const outcome = await chainStore.syncNetworkProjection();
                      if (outcome !== "applied") {
                        throw new Error(
                          "Network was added, but the wallet view could not refresh"
                        );
                      }
                      analyticsStore.logEvent("approve_click");
                      dispatchGlobalEventExceptSelf(
                        "keplr_suggested_chain_added"
                      );

                      if (!proceedNext && interactionInfo.interaction) {
                        if (interactionInfo.interactionInternal) {
                          navigate("/");
                        } else {
                          handleExternalInteractionWithNoProceedNext();
                        }
                      }
                    }
                  );
                } catch {
                  setApprovalError("Could not complete network approval.");
                } finally {
                  approvalPending.current = false;
                  loadingIndicator.setIsLoading("chain-suggest-switch", false);
                }
              }}
              text={<FormattedMessage id="chain.suggested.button.approve" />}
            />
          </div>
        </div>
      )}
    </EmptyLayout>
  );
});
