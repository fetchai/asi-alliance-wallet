import React, {
  FunctionComponent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import style from "./style.module.scss";

import { useStore } from "../../stores";

import { DataTab } from "./data-tab";
import { DetailsTab } from "./details-tab";
import { FormattedMessage } from "react-intl";

import { useNavigate } from "react-router";
import { observer } from "mobx-react-lite";
import {
  InsufficientFeeError,
  NotLoadedFeeError,
  useFeeConfig,
  useMemoConfig,
  useSignDocAmountConfig,
  useSignDocHelper,
  useZeroAllowedGasConfig,
} from "@keplr-wallet/hooks";
import { ADR36SignDocDetailsTab } from "./adr-36";
import {
  prepareSignRequest,
  assertSignRequestCurrent,
} from "./prepare-sign-request";
import {
  captureRequestedOwner,
  KEYRING_NOT_READY,
  rejectTargetForRenderedRequest,
} from "../../utils/requested-chain";
import { unescapeHTML } from "@keplr-wallet/common";
import { Dropdown } from "@components-v2/dropdown";
import { TabsPanel } from "@components-v2/tabs/tabsPanel-2";
import { ButtonV2 } from "@components-v2/buttons/button";
import {
  GetSidePanelEnabledMsg,
  GetSidePanelIsSupportedMsg,
} from "@keplr-wallet/background";
import { LedgerBox, LedgerGuideBoxProps } from "./ledger-guide-box";
// import { useUSBDevices } from "@utils/ledger";
import { InExtensionMessageRequester } from "@keplr-wallet/router-extension";
import {
  BACKGROUND_PORT,
  KeplrError as WalletError,
} from "@keplr-wallet/router";
import { ErrFailedInit } from "@keplr-wallet/background/src/ledger/types";
import {
  ErrFailedUnknown,
  ErrModuleLedgerSign,
} from "@keplr-wallet/background/build/ledger/types";
import { useInteractionInfo } from "@hooks/interaction";
import { useUnmount } from "@hooks/use-unmount";
import {
  getCosmosKeystoneSignBytes,
  handleCosmosPreSign,
  PreSignOptions,
} from "./utils/handle-cosmos-sign";
import {
  KeystoneQRCancelled,
  useKeystoneQRApproval,
} from "./keystone-qr-approval";
import { handleExternalInteractionWithNoProceedNext } from "@utils/side-panel";

// The interaction snapshot has not been fetched from background yet. Like
// keyring hydration this is a loading state, never a terminal error.
const INTERACTION_NOT_READY = "interaction_not_ready";

export const SignPageV2: FunctionComponent = observer(() => {
  const { chainStore, signInteractionStore, keyRingStore } = useStore();
  const captured = signInteractionStore.waitingRequest;
  const validateOwner = useMemo(
    () =>
      captured
        ? captureRequestedOwner(keyRingStore, {
            keyId: captured.data.keyId,
            keyType: captured.data.keyType,
          })
        : undefined,
    [captured?.id, keyRingStore]
  );
  useEffect(
    () => (validateOwner ? validateOwner.observe() : undefined),
    [validateOwner]
  );
  // Reject is bound to the request this render shows: its id, type and chain.
  // A handler kept from an older render compares its own rendered request with
  // the live one and skips a replacement, so the successor is never rejected by
  // the window that rendered its predecessor. Once the successor is rendered,
  // rejecting it works normally.
  const renderedRequest = captured
    ? {
        id: captured.id,
        type: captured.type,
        chainId: captured.data.chainId,
      }
    : undefined;
  const rejectCaptured = () => {
    const current = signInteractionStore.waitingRequest;
    const target = rejectTargetForRenderedRequest(
      renderedRequest,
      current
        ? {
            id: current.id,
            type: current.type,
            chainId: current.data.chainId,
          }
        : undefined
    );
    if (target)
      void signInteractionStore.rejectWithProceedNext(target, () => {});
  };
  try {
    if (!captured && !signInteractionStore.isInitialized)
      throw new Error(INTERACTION_NOT_READY);
    const request = prepareSignRequest(
      chainStore.chainInfos,
      signInteractionStore.waitingData
    );
    if (!validateOwner) throw new Error("missing_request");
    validateOwner();
    return (
      <RequestedSignPage
        key={request.id}
        request={request}
        validateOwner={validateOwner}
      />
    );
  } catch (error) {
    const message = String((error as Error).message);
    if (message === KEYRING_NOT_READY || message === INTERACTION_NOT_READY) {
      return (
        <div role="status" data-testid="sign-request-loading">
          <i className="fas fa-spinner fa-spin fa-2x text-gray" />
          <button onClick={rejectCaptured}>Reject request</button>
        </div>
      );
    }
    return (
      <div role="alert">
        {message}
        <button onClick={rejectCaptured}>Reject request</button>
      </div>
    );
  }
});

const RequestedSignPage: FunctionComponent<{
  request: {
    readonly id: string;
    readonly requestedChainId: string;
    readonly chainInfo: ReturnType<typeof useStore>["chainStore"]["current"];
  };
  validateOwner: () => void;
}> = observer(({ request: initialRequest, validateOwner }) => {
  const [request] = useState(() => initialRequest);
  const navigate = useNavigate();
  const {
    chainStore,
    keyRingStore,
    signInteractionStore,
    accountStore,
    queriesStore,
    ledgerInitStore,
  } = useStore();
  const current = request.chainInfo;
  const validate = () => {
    validateOwner();
    assertSignRequestCurrent(request, signInteractionStore.waitingData);
  };
  const isCurrent = () => {
    try {
      validate();
      return true;
    } catch {
      return false;
    }
  };
  const rejectCaptured = async () => {
    if (isCurrent())
      await signInteractionStore.rejectWithProceedNext(request.id, () => {});
  };
  // If the preferNoSetFee or preferNoSetMemo in sign options is true,
  // don't show the fee buttons/memo input by default
  // But, the sign options would be removed right after the users click the approve/reject button.
  // Thus, without this state, the fee buttons/memo input would be shown after clicking the approve buttion.
  const [isProcessing, setIsProcessing] = useState(false);
  const needSetIsProcessing =
    signInteractionStore.waitingData?.data.signOptions.preferNoSetFee ===
      true ||
    signInteractionStore.waitingData?.data.signOptions.preferNoSetMemo === true;

  const preferNoSetFee =
    signInteractionStore.waitingData?.data.signOptions.preferNoSetFee ===
      true || isProcessing;
  const preferNoSetMemo =
    signInteractionStore.waitingData?.data.signOptions.preferNoSetMemo ===
      true || isProcessing;

  const interactionInfo = useInteractionInfo({
    onWindowClose: () => {
      if (needSetIsProcessing) {
        setIsProcessing(true);
      }
      void rejectCaptured();
    },
    onUnmount: async () => {
      await rejectCaptured();
    },
  });

  const accountInfo = accountStore.getAccount(current.chainId);
  const [signer, setSigner] = useState("");
  const [origin, setOrigin] = useState<string | undefined>();
  const [isADR36WithString, setIsADR36WithString] = useState<
    boolean | undefined
  >();
  const [approveButtonClicked, setApproveButtonClicked] = useState(false);
  // const { testUSBDevices } = useUSBDevices();
  const [ledgerInfo, setLedgerInfo] = useState<
    LedgerGuideBoxProps | undefined
  >();
  const [sidePanelEnabled, setSidePanelEnabled] = useState(false);

  // There are services that sometimes use invalid tx to sign arbitrary data on the sign page.
  // In this case, there is no obligation to deal with it, but 0 gas is favorably allowed.
  const gasConfig = useZeroAllowedGasConfig(chainStore, current.chainId, 0);
  const amountConfig = useSignDocAmountConfig(
    chainStore,
    accountStore,
    current.chainId,
    signer
  );
  const feeConfig = useFeeConfig(
    chainStore,
    queriesStore,
    current.chainId,
    signer,
    amountConfig,
    gasConfig
  );
  const memoConfig = useMemoConfig(chainStore, current.chainId);

  const signDocHelper = useSignDocHelper(feeConfig, memoConfig);
  amountConfig.setSignDocHelper(signDocHelper);

  const [unmountPromise] = useState(() => {
    let resolver: () => void;
    const promise = new Promise<void>((resolve) => {
      resolver = resolve;
    });

    return {
      promise,
      resolver: resolver!,
    };
  });

  useUnmount(() => {
    unmountPromise.resolver();
  });

  useEffect(() => {
    if (signInteractionStore.waitingData) {
      const data = signInteractionStore.waitingData;
      if (!isCurrent()) return;
      if (data.data.signDocWrapper.isADR36SignDoc) {
        setIsADR36WithString(
          data.data.mode === "amino" &&
            !!data.data.signOptions.isADR36WithString
        );
      }
      setOrigin(data.data.origin);
      if (
        !data.data.signDocWrapper.isADR36SignDoc &&
        data.data.chainId !== data.data.signDocWrapper.chainId
      ) {
        // Validate the requested chain id and the chain id in the sign doc are same.
        // If the sign doc is for ADR-36, there is no chain id in the sign doc, so no need to validate.
        throw new Error("Chain id unmatched");
      }
      // [{ amount: 0|"0", denom }] → [] so the signed doc shows empty fee.
      // Do not fill average for that case only truly unset [] gets wallet fee.
      const fees = data.data.signDocWrapper.fees;
      const hasExplicitZeroFee =
        fees.length > 0 && fees.every((coin) => String(coin.amount) === "0");
      const isEmptyFee = fees.length === 0;

      let signDocWrapper = data.data.signDocWrapper;
      if (hasExplicitZeroFee && !signDocWrapper.isADR36SignDoc) {
        signDocWrapper = signDocWrapper.getTopUpOverridedWrapper({
          amount: [],
          gas: signDocWrapper.gas.toString(),
        });
      }

      signDocHelper.setSignDocWrapper(signDocWrapper);
      gasConfig.setGas(signDocWrapper.gas);
      let memo = signDocWrapper.memo;
      if (signDocWrapper.mode === "amino") {
        // For amino-json sign doc, the memo is escaped by default behavior of golang's json marshaller.
        // For normal users, show the escaped characters with unescaped form.
        // Make sure that the actual sign doc's memo should be escaped.
        // In this logic, memo should be escaped from account store or background's request signing function.
        memo = unescapeHTML(memo);
      }
      memoConfig.setMemo(memo);
      if (
        data.data.signOptions.preferNoSetFee &&
        !hasExplicitZeroFee &&
        !isEmptyFee &&
        fees[0]
      ) {
        feeConfig.setManualFee(fees[0]);
      } else if (
        !signDocWrapper.isADR36SignDoc &&
        !data.data.signOptions.preferNoSetFee &&
        isEmptyFee
      ) {
        // Wallet-owned fee (e.g. claim rewards): fill average for UI + signed doc.
        // Skip ADR-36 and preferNoSetFee — empty amount is intentional there.
        feeConfig.setFeeType("average");
      } else if (hasExplicitZeroFee) {
        // Keep amount [] — clear any prior feeType so helper doesn't re-inject a fee.
        feeConfig.setFeeType(undefined);
      }
      amountConfig.setDisableBalanceCheck(
        !!data.data.signOptions.disableBalanceCheck
      );
      feeConfig.setDisableBalanceCheck(
        !!data.data.signOptions.disableBalanceCheck
      );
      if (
        signDocWrapper.granter &&
        signDocWrapper.granter !== data.data.signer
      ) {
        feeConfig.setDisableBalanceCheck(true);
      }
      setSigner(data.data.signer);
    }
  }, [
    amountConfig,
    chainStore,
    gasConfig,
    memoConfig,
    feeConfig,
    signDocHelper,
    signInteractionStore.waitingData,
  ]);

  const isLoaded = isCurrent() && !!signDocHelper.signDocWrapper;

  // If this is undefined, show the chain name on the header.
  // If not, show the alternative title.

  const approveIsDisabled = (() => {
    if (!isLoaded) {
      return true;
    }

    if (!signDocHelper.signDocWrapper) {
      return true;
    }

    // If the sign doc is for ADR-36,
    // there is no error related to the fee or memo...
    if (signDocHelper.signDocWrapper.isADR36SignDoc) {
      return false;
    }

    return memoConfig.error != null || feeConfig.error != null;
  })();

  // The Approve button is gated by memoConfig.error/feeConfig.error, and FeeConfig
  // keeps its own balance check. Explain the block to the user instead of silently
  // disabling the button (loading / balance-query failure / insufficient balance).
  const approveBlockReason = (() => {
    if (!approveIsDisabled) {
      return undefined;
    }
    if (
      !signDocHelper.signDocWrapper ||
      signDocHelper.signDocWrapper.isADR36SignDoc
    ) {
      return undefined;
    }
    if (memoConfig.error) {
      return String(memoConfig.error.message);
    }
    const feeError = feeConfig.error;
    if (!feeError) {
      return undefined;
    }
    if (feeError instanceof NotLoadedFeeError) {
      // NotLoadedFeeError also covers other pending fee data (fee primitives,
      // spot price), not only the balance query — keep the wording about the fee.
      return <FormattedMessage id="sign.approve.blocked.checking-fee" />;
    }
    if (feeError instanceof InsufficientFeeError) {
      // A failed balance query also surfaces as InsufficientFeeError because the
      // unavailable balance compares as zero. Distinguish it from a real shortfall.
      const balanceQueryError = (() => {
        try {
          const feeDenom = feeConfig.fee?.currency.coinMinimalDenom;
          if (!feeDenom) {
            return false;
          }
          const bal = queriesStore
            .get(current.chainId)
            .queryBalances.getQueryBech32Address(feeConfig.sender)
            .balances.find((bal) => bal.currency.coinMinimalDenom === feeDenom);
          return Boolean(bal?.error);
        } catch {
          return false;
        }
      })();
      if (balanceQueryError) {
        return (
          <FormattedMessage id="sign.approve.blocked.balance-query-failed" />
        );
      }
      return <FormattedMessage id="input.fee.error.insufficient" />;
    }
    return String(feeError.message);
  })();

  const [isOpen, setIsOpen] = useState(true);
  const isADR36SignDoc =
    signDocHelper.signDocWrapper && signDocHelper.signDocWrapper.isADR36SignDoc;

  const tabs = [
    {
      id: "Details",
      component: isADR36SignDoc ? (
        <ADR36SignDocDetailsTab
          requestedChain={current}
          signDocWrapper={signDocHelper.signDocWrapper}
          isADR36WithString={isADR36WithString}
          origin={origin}
        />
      ) : (
        <DetailsTab
          requestedChain={current}
          requestedChainId={request.requestedChainId}
          validateRequest={validate}
          signDocHelper={signDocHelper}
          memoConfig={memoConfig}
          feeConfig={feeConfig}
          gasConfig={gasConfig}
          isInternal={
            interactionInfo.interaction && interactionInfo.interactionInternal
          }
          preferNoSetFee={preferNoSetFee}
          preferNoSetMemo={preferNoSetMemo}
          isNeedLedgerEthBlindSigning={
            accountStore.getAccount(current.chainId).isNanoLedger
          }
        />
      ),
    },
    {
      id: "Data",
      component: <DataTab signDocHelper={signDocHelper} />,
    },
  ];

  useEffect(() => {
    const msg = new GetSidePanelIsSupportedMsg();
    new InExtensionMessageRequester()
      .sendMessage(BACKGROUND_PORT, msg)
      .then((_) => {
        const msg = new GetSidePanelEnabledMsg();
        new InExtensionMessageRequester()
          .sendMessage(BACKGROUND_PORT, msg)
          .then((res) => {
            setSidePanelEnabled(res.enabled);
          });
      });
  }, []);

  function calculateHeight() {
    /// Adjusting tab height according to ledger guide box
    if (sidePanelEnabled) {
      return ledgerInfo ? "70%" : "80%";
    }

    return ledgerInfo
      ? ledgerInfo.ledgerError.code === ErrFailedInit
        ? "245px"
        : "265px"
      : "320px";
  }

  const keystoneQR = useKeystoneQRApproval();
  const keystoneApproving = useRef(false);
  const [keystoneError, setKeystoneError] = useState<string>();

  const approve = async () => {
    if (!isCurrent() || keystoneApproving.current) return;
    const interactionData = signInteractionStore.waitingData;
    const signDocWrapper = signDocHelper.signDocWrapper;
    if (signDocWrapper && interactionData) {
      const isKeystone = interactionData.data.keyType === "keystone";
      let presignOptions: PreSignOptions | undefined;
      let validateApproval = validate;
      try {
        setApproveButtonClicked(true);
        if (isKeystone) {
          keystoneApproving.current = true;
          setKeystoneError(undefined);
          const chain = chainStore.getChain(request.requestedChainId);
          if (
            chain.bip44.coinType === 60 ||
            chain.hasFeature("eth-address-gen") ||
            chain.hasFeature("eth-key-sign")
          ) {
            throw new Error("Keystone QR signing is unavailable for Ethermint");
          }

          const ownerId = keyRingStore.selectedKeyInfo?.id;
          const original = interactionData.data;
          const originalPayload = getCosmosKeystoneSignBytes(
            original.signDocWrapper
          );
          const publicKey = Buffer.from(original.pubKey);
          const effectivePayload = getCosmosKeystoneSignBytes(signDocWrapper);
          validateApproval = () => {
            keystoneQR.assertMounted();
            validate();
            if (keyRingStore.selectedKeyInfo?.id !== ownerId) {
              throw new Error("wallet_changed");
            }
            const latest = signInteractionStore.waitingData?.data;
            const effective = signDocHelper.signDocWrapper;
            if (
              !latest ||
              latest.keyType !== "keystone" ||
              latest.origin !== original.origin ||
              latest.signer !== original.signer ||
              !publicKey.equals(latest.pubKey) ||
              latest.signDocWrapper.mode !== original.signDocWrapper.mode ||
              latest.signDocWrapper.isDirectAux !==
                original.signDocWrapper.isDirectAux ||
              !originalPayload.equals(
                getCosmosKeystoneSignBytes(latest.signDocWrapper)
              ) ||
              !effective ||
              effective.mode !== signDocWrapper.mode ||
              effective.isDirectAux !== signDocWrapper.isDirectAux ||
              !effectivePayload.equals(getCosmosKeystoneSignBytes(effective)) ||
              !effectivePayload.equals(
                getCosmosKeystoneSignBytes(signDocWrapper)
              )
            ) {
              throw new Error("The Keystone signing request changed");
            }
          };
          presignOptions = {
            scanQRCode: (ur) => keystoneQR.scanQRCode(ur, validateApproval),
          };
        } else if (interactionData.data.keyType === "ledger") {
          presignOptions = {
            useWebHID: ledgerInitStore.isWebHID,
            signEthPlainJSON: chainStore
              .getChain(current.chainId)
              .hasFeature("evm-ledger-sign-plain-json"),
          };
        }

        const signature = await handleCosmosPreSign(
          interactionData,
          signDocWrapper,
          presignOptions
        );

        validateApproval();
        if (interactionData.data.keyType === "ledger") {
          setLedgerInfo({
            isWarning: false,
            title: "Sign on Ledger",
            ledgerError: new WalletError(
              ErrModuleLedgerSign,
              ErrFailedUnknown,
              "To proceed, please review and approve the transaction on your Ledger device."
            ),
          });
        }
        if (needSetIsProcessing) {
          setIsProcessing(true);
        }

        await signInteractionStore.approveWithProceedNext(
          interactionData.id,
          signDocWrapper,
          signature,
          async (proceedNext) => {
            if (!proceedNext) {
              if (
                interactionInfo.interaction &&
                !interactionInfo.interactionInternal
              ) {
                handleExternalInteractionWithNoProceedNext();
              }
            }
            if (
              interactionInfo.interaction &&
              interactionInfo.interactionInternal
            ) {
              await unmountPromise.promise;
            }
          },
          {
            preDelay: 200,
            validate: validateApproval,
          }
        );
      } catch (e) {
        if (!isCurrent()) return;
        if (isKeystone) {
          try {
            keystoneQR.assertMounted();
          } catch {
            return;
          }
          setApproveButtonClicked(false);
          if (!(e instanceof KeystoneQRCancelled)) {
            setKeystoneError(e instanceof Error ? e.message : String(e));
          }
          return;
        }
        console.log(e);

        setApproveButtonClicked(false);

        if (e instanceof WalletError && e.module === ErrModuleLedgerSign) {
          setLedgerInfo({
            isWarning: true,
            title: "Error",
            ledgerError: e,
          });
        } else if (interactionData.data.keyType === "ledger") {
          setLedgerInfo({
            isWarning: true,
            title: "Error",
            ledgerError: new WalletError(
              ErrModuleLedgerSign,
              ErrFailedInit,
              "Please connect your Ledger account"
            ),
          });
        }
      } finally {
        if (isKeystone) keystoneApproving.current = false;
      }
    }
  };

  if (keystoneQR.dialog) return keystoneQR.dialog;

  return (
    <div>
      {
        /*
         Show the informations of tx when the sign data is delivered.
         If sign data not delivered yet, show the spinner alternatively.
         */
        isLoaded ? (
          <div>
            <Dropdown
              styleProp={{ height: "98%" }}
              title={"Confirm transaction"}
              closeClicked={() => {
                void rejectCaptured();
                if (window.history.length > 1) {
                  navigate(-1);
                } else {
                  navigate("/");
                }
              }}
              setIsOpen={setIsOpen}
              isOpen={isOpen}
            >
              <TabsPanel tabs={tabs} tabHeight={calculateHeight()} />
              {ledgerInfo ? (
                <div
                  style={{
                    position: "fixed",
                    bottom: "80px",
                    width: "94%",
                  }}
                >
                  <LedgerBox
                    isWarning={ledgerInfo.isWarning}
                    title={ledgerInfo.title}
                    ledgerError={ledgerInfo.ledgerError}
                  />
                </div>
              ) : null}
              {keystoneError && <div role="alert">{keystoneError}</div>}
              {approveBlockReason ? (
                <div
                  className={style["approve-block-reason"]}
                  role="status"
                  data-testid="approve-block-reason"
                >
                  {approveBlockReason}
                </div>
              ) : null}
              <div className={style["buttons"]}>
                {keyRingStore.selectedKeyInfo?.type === "ledger" &&
                approveButtonClicked ? (
                  <ButtonV2
                    variant="dark"
                    styleProps={{
                      position: "fixed",
                      bottom: "12px",
                      width: "94%",
                      height: "56px",
                    }}
                    disabled={approveButtonClicked}
                    btnBgEnabled={true}
                    text={
                      <div>
                        <FormattedMessage id="sign.button.confirm-ledger" />{" "}
                        <i className="fa fa-spinner fa-spin fa-fw" />
                      </div>
                    }
                  />
                ) : (
                  <ButtonV2
                    variant="dark"
                    styleProps={{
                      position: "fixed",
                      bottom: "12px",
                      width: "94%",
                      height: "56px",
                    }}
                    disabled={
                      approveIsDisabled ||
                      accountInfo.broadcastInProgress ||
                      (keyRingStore.selectedKeyInfo?.type === "keystone" &&
                        approveButtonClicked)
                    }
                    btnBgEnabled={true}
                    text={
                      accountInfo.broadcastInProgress ? (
                        <span>
                          <i className="fas fa-spinner fa-spin ml-2" />{" "}
                          {approveButtonClicked
                            ? "Transaction in progress"
                            : "Previous transaction in progress"}
                        </span>
                      ) : (
                        "Approve transaction"
                      )
                    }
                    dataLoading={accountInfo.broadcastInProgress}
                    onClick={async (e: any) => {
                      e.preventDefault();
                      await approve();
                    }}
                  />
                )}
              </div>
            </Dropdown>
          </div>
        ) : (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <i className="fas fa-spinner fa-spin fa-2x text-gray" />
          </div>
        )
      }
    </div>
  );
});
