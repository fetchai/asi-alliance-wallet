import React, { FunctionComponent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useIntl, FormattedMessage } from "react-intl";

import { reaction } from "mobx";
import {
  resolveTokenAddBinding,
  shouldInitTokenAddAccount,
  tokenAddSubmitRequiresReadyAccount,
} from "./prepare-token-add-request";

import style from "./style.module.scss";
import { ButtonV2 } from "@components-v2/buttons/button";
import { Form } from "reactstrap";
import { Input } from "@components-v2/form";
import { observer } from "mobx-react-lite";
import { useStore } from "../../../../stores";
import { useForm } from "react-hook-form";
import { Bech32Address } from "@keplr-wallet/cosmos";
import {
  CW20Currency,
  Erc20Currency,
  Secret20Currency,
} from "@keplr-wallet/types";
import { useInteractionInfo } from "@keplr-wallet/hooks";
import { useLoadingIndicator } from "@components/loading-indicator";
import { useNotification } from "@components/notification";
import { isAddress } from "@ethersproject/address";
import { HeaderLayout } from "@layouts-v2/header-layout";
import { TXNTYPE } from "../../../../config";
import { handleExternalInteractionWithNoProceedNext } from "@utils/side-panel";
import { isPureEvmChain } from "@utils/filters";

interface FormData {
  contractAddress: string;
  // For the secret20
  viewingKey: string;
}

export const AddTokenPage: FunctionComponent = observer(() => {
  const intl = useIntl();
  const navigate = useNavigate();
  const location = useLocation();

  const {
    chainStore,
    queriesStore,
    accountStore,
    tokensStore,
    analyticsStore,
    keyRingStore,
  } = useStore();

  const waiting = tokensStore.waitingSuggestedToken;
  const binding = resolveTokenAddBinding(
    waiting ? "" : chainStore.current.chainId,
    chainStore,
    waiting
  );
  const current =
    binding.mode === "suggested_unresolved"
      ? undefined
      : chainStore.getChain(binding.effectiveChainId);
  const supported =
    current != null && !(current.features ?? []).includes("cardano");
  const accountInfo =
    current && supported ? accountStore.getAccount(current.chainId) : undefined;
  const renderedWallet = keyRingStore.selectedKeyInfo;
  const renderedStatus = keyRingStore.status;
  const walletCurrent = () =>
    renderedStatus === "unlocked" &&
    keyRingStore.status === renderedStatus &&
    renderedWallet != null &&
    keyRingStore.selectedKeyInfo === renderedWallet;
  const capturedId = waiting?.id;
  const capturedChain = waiting?.data?.chainId;
  const capturedAddress = waiting?.data?.contractAddress;
  const stillCurrent = () => {
    if (!walletCurrent()) return false;
    const now = tokensStore.waitingSuggestedToken;
    return capturedId
      ? now?.id === capturedId &&
          Object.is(now.data?.chainId, capturedChain) &&
          now.data?.contractAddress === capturedAddress
      : !now &&
          binding.mode === "manual" &&
          chainStore.current.chainId === binding.effectiveChainId;
  };
  // An in-flight submit owns its own captured cleanup; never reject a newly
  // rendered queue item while an older Secret20 continuation is leaving.
  const submitting = useRef(false);
  const cleanup = useRef({
    id: capturedId,
    chain: capturedChain,
    wallet: renderedWallet,
    status: renderedStatus,
    account: accountInfo,
  });
  const interactionInfo = useInteractionInfo(() => {
    const original = cleanup.current;
    const now = tokensStore.waitingSuggestedToken;
    if (
      !submitting.current &&
      original.id &&
      now?.id === original.id &&
      Object.is(now.data?.chainId, original.chain) &&
      original.status === "unlocked" &&
      keyRingStore.status === original.status &&
      keyRingStore.selectedKeyInfo === original.wallet &&
      original.account?.txTypeInProgress !== TXNTYPE.createSecret20ViewingKey
    ) {
      void tokensStore
        .rejectSuggestedToken(original.id, () => {}, {
          expectedChainId: original.chain,
        })
        .catch(() => {});
    }
  });

  const form = useForm<FormData>({
    defaultValues: {
      contractAddress: "",
      viewingKey: "",
    },
  });

  const contractAddress = form.watch("contractAddress");

  useEffect(() => {
    if (waiting && typeof waiting.data?.contractAddress === "string") {
      form.setValue("contractAddress", waiting.data.contractAddress);
    }
    if (waiting?.data?.viewingKey) {
      form.setValue("viewingKey", waiting.data.viewingKey);
    }
  }, [
    waiting?.id,
    waiting?.data?.contractAddress,
    waiting?.data?.viewingKey,
    form,
  ]);

  useEffect(() => {
    if (
      walletCurrent() &&
      accountInfo &&
      shouldInitTokenAddAccount(accountInfo.walletStatus)
    ) {
      void accountInfo.init();
    }
  }, [accountInfo, accountInfo?.walletStatus, renderedWallet, renderedStatus]);

  const isSecret20 = (current?.features ?? []).includes("secretwasm");
  const isEvm = current != null && isPureEvmChain(current);
  const queries =
    supported && current ? queriesStore.get(current.chainId) : undefined;
  const query = isEvm
    ? queries?.evm.queryErc20Metadata
    : isSecret20
    ? queries?.secret.querySecret20ContractInfo
    : queries?.cosmwasm.querycw20ContractInfo;
  const effectiveAddress = waiting
    ? typeof capturedAddress === "string"
      ? capturedAddress
      : ""
    : contractAddress;
  const queryContractInfo = query?.getQueryContract(effectiveAddress);

  const tokenInfo = queryContractInfo?.tokenInfo;
  const [isOpenSecret20ViewingKey, setIsOpenSecret20ViewingKey] =
    useState(false);

  const notification = useNotification();
  const loadingIndicator = useLoadingIndicator();

  const createViewingKey = async (): Promise<string> => {
    return new Promise((resolve, reject) => {
      accountInfo!.secret
        .createSecret20ViewingKey(
          effectiveAddress,
          "",
          {},
          {},
          (_, viewingKey) => {
            loadingIndicator.setIsLoading("create-veiwing-key", false);

            resolve(viewingKey);
          }
        )
        .then(() => {
          loadingIndicator.setIsLoading("create-veiwing-key", true);
        })
        .catch(reject);
    });
  };

  const currencyAlreadyAdded = current?.currencies.find((currency) => {
    return (
      "contractAddress" in currency &&
      currency.contractAddress.toLowerCase() === effectiveAddress.toLowerCase()
    );
  })
    ? "Currency already added"
    : undefined;

  const queryError =
    contractAddress.length &&
    (form.formState.errors.contractAddress
      ? form.formState.errors.contractAddress.message
      : tokenInfo == null
      ? (queryContractInfo?.error?.data as any)?.error ||
        queryContractInfo?.error?.message
      : undefined)
      ? "Invalid address"
      : undefined;

  const isError = currencyAlreadyAdded || queryError;

  return (
    <HeaderLayout
      smallTitle={true}
      showTopMenu={true}
      showChainName={false}
      canChangeChainInfo={false}
      alternativeTitle={intl.formatMessage({
        id: "setting.token.add",
      })}
      onBackButton={
        interactionInfo.interaction
          ? undefined
          : () => {
              analyticsStore.logEvent("back_click", {
                pageName: "Add a Token",
              });
              navigate(-1);
            }
      }
      showBottomMenu={false}
    >
      {waiting ? (
        <button
          type="button"
          onClick={async () => {
            if (!stillCurrent() || !capturedId) return;
            try {
              await tokensStore.rejectSuggestedToken(
                capturedId,
                (proceedNext) => {
                  if (!proceedNext && stillCurrent()) navigate("/");
                },
                { expectedChainId: capturedChain }
              );
            } catch {
              /* Replacement belongs to its own action. */
            }
          }}
        >
          Reject request
        </button>
      ) : null}
      <Form
        className={style["container"]}
        onSubmit={form.handleSubmit(async (data) => {
          if (
            submitting.current ||
            !stillCurrent() ||
            !supported ||
            isError ||
            !tokenInfo?.name ||
            !tokenInfo.symbol ||
            tokenInfo.decimals == null ||
            !current ||
            !accountInfo ||
            (tokenAddSubmitRequiresReadyAccount({
              isSecret20,
              isImportingViewingKey:
                isOpenSecret20ViewingKey || !!data.viewingKey,
            }) &&
              !accountInfo.isReadyToSendTx)
          )
            return;
          const metadata = {
            name: tokenInfo.name,
            symbol: tokenInfo.symbol,
            decimals: tokenInfo.decimals,
          };
          submitting.current = true;
          let invalidated = false;
          const dispose = reaction(
            () => [keyRingStore.status, keyRingStore.selectedKeyInfo],
            () => {
              invalidated = true;
            },
            { equals: (a, b) => a[0] === b[0] && a[1] === b[1] }
          );
          const valid = () => !invalidated && stillCurrent();
          const finish = () => {
            if (
              interactionInfo.interaction &&
              !interactionInfo.interactionInternal
            ) {
              window.close();
            } else {
              if (location.hash === "#agent") navigate(-1);
              navigate("/");
            }
          };
          try {
            let viewingKey = data.viewingKey;
            if (isSecret20 && !viewingKey && !isOpenSecret20ViewingKey) {
              try {
                viewingKey = await createViewingKey();
              } catch {
                if (!valid()) return;
                notification.push({
                  placement: "top-center",
                  type: "danger",
                  duration: 2,
                  content: "Failed to create the viewing key",
                  canDelete: true,
                  transition: { duration: 0.25 },
                });
                if (capturedId) {
                  await tokensStore.rejectSuggestedToken(
                    capturedId,
                    (proceedNext) => {
                      if (!proceedNext && valid()) finish();
                    },
                    { expectedChainId: capturedChain }
                  );
                }
                return;
              }
            }
            if (!valid() || (isSecret20 && !viewingKey)) return;
            const currency: CW20Currency | Erc20Currency | Secret20Currency = {
              type: isSecret20 ? "secret20" : isEvm ? "erc20" : "cw20",
              contractAddress: effectiveAddress,
              coinMinimalDenom: metadata.name,
              coinDenom: metadata.symbol,
              coinDecimals: metadata.decimals,
              ...(isSecret20 ? { viewingKey } : {}),
            } as CW20Currency | Erc20Currency | Secret20Currency;
            if (binding.mode === "suggested") {
              await tokensStore.approveSuggestedTokenWithProceedNext(
                binding.interactionId,
                currency,
                (proceedNext) => {
                  if (!proceedNext && valid()) {
                    if (
                      interactionInfo.interaction &&
                      !interactionInfo.interactionInternal
                    ) {
                      handleExternalInteractionWithNoProceedNext();
                    } else finish();
                  }
                },
                { expectedChainId: binding.waitingChainId }
              );
            } else if (binding.mode === "manual") {
              await tokensStore.addToken(binding.effectiveChainId, currency);
              if (valid()) {
                analyticsStore.logEvent("save_click", {
                  pageName: "Add a Token",
                });
                finish();
              }
            }
          } catch {
            // Stale/obsolete interactions cannot navigate or close replacements.
          } finally {
            dispose();
            submitting.current = false;
          }
        })}
      >
        <div className={style["label"]}>
          {intl.formatMessage({
            id: "setting.token.add.contract-address",
          })}
        </div>
        <Input
          className={style["input"]}
          formGroupClassName={style["formGroup"]}
          type="text"
          autoComplete="off"
          readOnly={tokensStore.waitingSuggestedToken != null}
          {...form.register("contractAddress", {
            required: "Contract address is required",
            validate: (value: string): string | undefined => {
              try {
                if (isEvm) {
                  return isAddress(value) ? undefined : "Invalid Address";
                }

                Bech32Address.validate(
                  value,
                  current?.bech32Config?.bech32PrefixAccAddr
                );
              } catch {
                return "Invalid address";
              }
            },
          })}
          error={isError}
          text={
            queryContractInfo?.isFetching && contractAddress.length ? (
              <i className="fas fa-spinner fa-spin" />
            ) : undefined
          }
        />
        <div className={style["label"]}>
          {intl.formatMessage({
            id: "setting.token.add.name",
          })}
        </div>
        <Input
          style={{ height: "43px" }}
          className={style["input"]}
          type="text"
          value={tokenInfo?.name ?? "-"}
          readOnly={true}
        />
        <div className={style["label"]}>
          {intl.formatMessage({
            id: "setting.token.add.symbol",
          })}
        </div>
        <Input
          style={{ height: "43px" }}
          className={style["input"]}
          type="text"
          value={tokenInfo?.symbol ?? "-"}
          readOnly={true}
        />
        <div className={style["label"]}>
          {intl.formatMessage({
            id: "setting.token.add.decimals",
          })}
        </div>
        <Input
          style={{ height: "43px" }}
          className={style["input"]}
          type="text"
          value={tokenInfo?.decimals ?? "-"}
          readOnly={true}
        />
        {isSecret20 && isOpenSecret20ViewingKey ? (
          <React.Fragment>
            <div className={style["label"]}>
              {intl.formatMessage({
                id: "setting.token.add.secret20.viewing-key",
              })}
            </div>{" "}
            <Input
              style={{ height: "43px" }}
              className={style["input"]}
              type="text"
              autoComplete="off"
              {...form.register("viewingKey", {
                required: "Viewing key is required",
              })}
              error={
                form.formState.errors.viewingKey
                  ? form.formState.errors.viewingKey.message
                  : undefined
              }
            />
          </React.Fragment>
        ) : null}
        <div style={{ flex: 1 }} />
        {isSecret20 ? (
          <div className="custom-control custom-checkbox mb-2">
            <input
              className={`${"custom-control-input"} ${style["checkbox"]}`}
              id="viewing-key-checkbox"
              type="checkbox"
              checked={isOpenSecret20ViewingKey}
              onChange={() => {
                setIsOpenSecret20ViewingKey((value) => !value);
              }}
            />
            <label
              className={`${"custom-control-label"} ${style["checkboxLabel"]}`}
              htmlFor="viewing-key-checkbox"
              style={{ color: "#666666", paddingTop: "1px" }}
            >
              <FormattedMessage id="setting.token.add.secret20.checkbox.import-viewing-key" />
            </label>
          </div>
        ) : null}
        <ButtonV2
          variant="dark"
          text=""
          disabled={
            isError !== undefined ||
            tokenInfo == null ||
            !supported ||
            !walletCurrent() ||
            (tokenAddSubmitRequiresReadyAccount({
              isSecret20,
              isImportingViewingKey:
                isOpenSecret20ViewingKey || !!form.watch("viewingKey"),
            }) &&
              !accountInfo?.isReadyToSendTx)
          }
          dataLoading={
            accountInfo?.txTypeInProgress === TXNTYPE.createSecret20ViewingKey
          }
          styleProps={{
            height: "56px",
          }}
        >
          <FormattedMessage id="setting.token.add.button.submit" />
        </ButtonV2>
      </Form>
    </HeaderLayout>
  );
});
