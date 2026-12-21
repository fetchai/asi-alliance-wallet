import React, { FunctionComponent, useEffect, useRef, useState } from "react";
import { CardModal } from "../card";
import { Alert, ScrollView, Text, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { useStore } from "stores/index";
import {
  useFeeConfig,
  useMemoConfig,
  useSignDocAmountConfig,
  useSignDocHelper,
  useZeroAllowedGasConfig,
} from "@keplr-wallet/hooks";
import { Button } from "components/button";
import { Msg as AminoMsg } from "@keplr-wallet/types";
import { Msg } from "./msg";
import { observer } from "mobx-react-lite";
import { WCMessageRequester } from "stores/wallet-connect/msg-requester";
import { WCAppLogoAndName } from "components/wallet-connect";
import { renderAminoMessage } from "./amino";
import { renderDirectMessage } from "./direct";
import { AnyWithUnpacked } from "@keplr-wallet/cosmos";
import { unescapeHTML } from "@keplr-wallet/common";
import { useUnmount } from "hooks/use-unmount";
import { MemoInputView } from "components/new/card-view/memo-input";
import { BlurBackground } from "components/new/blur-background/blur-background";
import { FeeInSign } from "modals/sign/fee";
import { TabBarView } from "components/new/tab-bar/tab-bar";
import { DataTab } from "./data-tab";
import { LedgerGranterModal } from "modals/ledger";
import { LedgerTransectionGuideModel } from "modals/ledger/ledger-transection";
// The id/owner/chain/payload binding for the approval path
// (captured request + approveWithProceedNext validate + captured-id rejects).
import {
  approveCapturedSignRequest,
  captureRequestedOwner,
  prepareSignRequest,
  rejectCapturedSignRequest,
} from "./sign-approval-binding";
import { LedgerPairingCancelled, signWithCosmosLedger } from "./ledger-sign";
import type { SignInteractionStore } from "@keplr-wallet/stores-core";

type WaitingSign = NonNullable<SignInteractionStore["waitingData"]>;
type SignModalProps = {
  isOpen: boolean;
  close: () => void;
};

enum TransactionTabEnum {
  Details = "Details",
  Data = "Data",
}

export const SignModal: FunctionComponent<SignModalProps> = observer(
  (props) => {
    const { signInteractionStore, chainStore } = useStore();
    const waiting = signInteractionStore.waitingData;
    if (!waiting) return null;
    try {
      const request = prepareSignRequest(chainStore.chainInfos, waiting);
      if (request.isTypedData) {
        return (
          <CardModal
            isOpen={props.isOpen}
            title="Cosmos EIP-712 signing is unavailable on mobile"
            close={props.close}
          >
            <Button text="Reject request" onPress={props.close} />
          </CardModal>
        );
      }
      return (
        <SignRequestModal
          key={request.id}
          initialRequest={request}
          initialData={waiting.data}
          {...props}
        />
      );
    } catch {
      return (
        <CardModal
          isOpen={props.isOpen}
          title="Unable to display signing request"
          close={props.close}
        />
      );
    }
  }
);

const SignRequestModal: FunctionComponent<
  SignModalProps & {
    initialRequest: ReturnType<typeof prepareSignRequest>;
    initialData: WaitingSign["data"];
  }
> = observer(({ isOpen, close, initialRequest, initialData }) => {
  const {
    chainStore,
    accountStore,
    queriesStore,
    walletConnectStore,
    signInteractionStore,
    keyRingStore,
    ledgerInitStore,
  } = useStore();

  const [captured] = useState(() => initialRequest);
  const [data] = useState(() => initialData);
  const [validateOwner] = useState(() => captureRequestedOwner(keyRingStore));
  useEffect(() => validateOwner.observe(), [validateOwner]);

  const closed = useRef(false);
  const pairingRef = useRef<((deviceId?: string) => void) | undefined>();
  const [pairing, setPairing] = useState<typeof pairingRef.current>();

  // Unmount can reject only the interaction this modal displayed (never a
  // replacement that appeared meanwhile, never an unrelated sign request).
  useUnmount(() => {
    closed.current = true;
    pairingRef.current?.();
    pairingRef.current = undefined;
    void rejectCapturedSignRequest(
      signInteractionStore,
      captured,
      validateOwner
    );
  });

  const wcSession = WCMessageRequester.isVirtualSessionURL(captured.origin)
    ? walletConnectStore.getSession(
        WCMessageRequester.getSessionIdFromVirtualURL(captured.origin)
      )
    : undefined;

  const style = useStyle();
  const { requestedChainId: chainId, signer, isInternal } = captured;
  const [isApproving, setIsApproving] = useState(false);
  const approving = useRef(false);

  // There are services that sometimes use invalid tx to sign arbitrary data on the sign page.
  // In this case, there is no obligation to deal with it, but 0 gas is favorably allowed.
  const gasConfig = useZeroAllowedGasConfig(chainStore, chainId, 0);
  const amountConfig = useSignDocAmountConfig(
    chainStore,
    accountStore,
    chainId,
    signer
  );
  const feeConfig = useFeeConfig(
    chainStore,
    queriesStore,
    chainId,
    signer,
    amountConfig,
    gasConfig
  );
  const memoConfig = useMemoConfig(chainStore, chainId);

  const signDocHelper = useSignDocHelper(feeConfig, memoConfig);
  amountConfig.setSignDocHelper(signDocHelper);

  const [selectedId, setSelectedId] = useState(TransactionTabEnum.Details);

  const [showLedgerGuide, setShowLedgerGuide] = useState(false);

  const selectLedgerDevice = () => {
    setShowLedgerGuide(false);
    return new Promise<string | undefined>((resolve) => {
      pairingRef.current = resolve;
      setPairing(() => resolve);
    });
  };

  useEffect(() => {
    setShowLedgerGuide(ledgerInitStore.isShowSignTxnGuide);
  }, [ledgerInitStore.isShowSignTxnGuide]);

  useEffect(() => {
    const wrapper = data.signDocWrapper;
    gasConfig.setGas(wrapper.gas);
    memoConfig.setMemo(
      wrapper.mode === "amino" ? unescapeHTML(wrapper.memo) : wrapper.memo
    );
    if (data.signOptions.preferNoSetFee && wrapper.fees[0]) {
      feeConfig.setManualFee(wrapper.fees[0]);
    } else {
      feeConfig.setFeeType("average");
    }
    signDocHelper.setSignDocWrapper(wrapper);
  }, [data, feeConfig, gasConfig, memoConfig, signDocHelper]);

  const mode = signDocHelper.signDocWrapper
    ? signDocHelper.signDocWrapper.mode
    : "none";
  const msgs = signDocHelper.signDocWrapper
    ? signDocHelper.signDocWrapper.mode === "amino"
      ? signDocHelper.signDocWrapper.aminoSignDoc.msgs
      : signDocHelper.signDocWrapper.protoSignDoc.txMsgs
    : [];

  const renderedMsgs = (() => {
    if (mode === "amino") {
      return (msgs as readonly AminoMsg[]).map((msg, i) => {
        const account = accountStore.getAccount(chainId);
        const chainInfo = chainStore.getChain(chainId);
        const { title, content, scrollViewHorizontal } = renderAminoMessage(
          account,
          msg,
          chainInfo.currencies
        );

        return (
          <View key={i.toString()}>
            <Msg title={title}>
              {scrollViewHorizontal ? (
                <ScrollView
                  showsHorizontalScrollIndicator={false}
                  indicatorStyle={"black"}
                  nestedScrollEnabled={true}
                  scrollEnabled={true}
                  showsVerticalScrollIndicator={false}
                >
                  <Text
                    style={
                      style.flatten(["body3", "color-text-low"]) as ViewStyle
                    }
                  >
                    {content}
                  </Text>
                </ScrollView>
              ) : (
                <Text
                  style={
                    style.flatten([
                      "text-caption2",
                      "color-gray-300",
                    ]) as ViewStyle
                  }
                >
                  {content}
                </Text>
              )}
            </Msg>
            {msgs.length - 1 !== i ? (
              <View
                style={
                  style.flatten([
                    "height-1",
                    "background-color-gray-100",
                    "margin-x-16",
                  ]) as ViewStyle
                }
              />
            ) : null}
          </View>
        );
      });
    } else if (mode === "direct") {
      return (msgs as AnyWithUnpacked[]).map((msg, i) => {
        const chainInfo = chainStore.getChain(chainId);
        const { title, content } = renderDirectMessage(
          msg,
          chainInfo.currencies
        );

        return (
          <View key={i.toString()}>
            <Msg title={title}>
              <Text
                style={style.flatten(["body3", "color-text-low"]) as ViewStyle}
              >
                {content}
              </Text>
            </Msg>
            {msgs.length - 1 !== i ? (
              <View
                style={
                  style.flatten([
                    "height-1",
                    "background-color-gray-100",
                    "margin-x-16",
                  ]) as ViewStyle
                }
              />
            ) : null}
          </View>
        );
      });
    } else {
      return null;
    }
  })();

  if (!isOpen) {
    return null;
  }

  if (pairing) {
    const finishPairing = (deviceId?: string) => {
      if (pairingRef.current !== pairing) return;
      pairingRef.current = undefined;
      setPairing(undefined);
      if (deviceId) setShowLedgerGuide(true);
      pairing(deviceId);
    };
    return (
      <LedgerGranterModal
        isOpen={isOpen}
        close={() => finishPairing()}
        probeConnection={false}
        onSelectDevice={async (deviceId) => finishPairing(deviceId)}
      />
    );
  }

  return (
    <CardModal
      isOpen={isOpen}
      title="Confirm transaction"
      close={() => {
        closed.current = true;
        close();
      }}
    >
      <TabBarView
        listItem={TransactionTabEnum}
        selected={selectedId}
        setSelected={setSelectedId}
        containerStyle={
          style.flatten(["margin-y-0", "margin-bottom-10"]) as ViewStyle
        }
      />
      {wcSession ? (
        <WCAppLogoAndName
          containerStyle={style.flatten(["margin-y-14"]) as ViewStyle}
          peerMeta={wcSession.peerMeta}
        />
      ) : null}
      {selectedId === TransactionTabEnum.Details ? (
        <React.Fragment>
          <View style={style.flatten(["margin-y-16"]) as ViewStyle}>
            <Text style={style.flatten(["margin-bottom-3"]) as ViewStyle}>
              <Text
                style={
                  style.flatten(["subtitle3", "color-gray-300"]) as ViewStyle
                }
              >
                {`${msgs.length.toString()} `}
              </Text>
              <Text
                style={
                  style.flatten(["subtitle3", "color-gray-300"]) as ViewStyle
                }
              >
                {msgs.length > 1 ? "Messages" : "Message"}
              </Text>
            </Text>
            <BlurBackground
              borderRadius={12}
              backgroundBlur={false}
              containerStyle={[
                style.flatten(["border-radius-8", "overflow-hidden"]),
                { backgroundColor: "#f6f6f6" },
              ]}
            >
              <ScrollView
                indicatorStyle={"black"}
                nestedScrollEnabled={true}
                scrollEnabled={true}
                showsVerticalScrollIndicator={false}
                style={[
                  style.flatten(["max-height-180"]) as ViewStyle,
                  { overflow: "scroll" },
                ]}
              >
                {renderedMsgs}
              </ScrollView>
            </BlurBackground>
          </View>
          <MemoInputView
            label="Memo"
            memoConfig={memoConfig}
            error={memoConfig.error?.message}
            editable={false}
            signOptions={data.signOptions}
            containerStyle={style.flatten(["margin-bottom-16"]) as ViewStyle}
          />
          <FeeInSign
            feeConfig={feeConfig}
            gasConfig={gasConfig}
            signOptions={data.signOptions}
            isInternal={isInternal}
          />
        </React.Fragment>
      ) : (
        <DataTab signDocHelper={signDocHelper} />
      )}

      <Button
        text="Approve Transaction"
        textStyle={style.flatten(["body2", "color-white"]) as ViewStyle}
        containerStyle={
          style.flatten([
            "border-radius-64",
            "margin-top-20",
            "background-color-dark",
          ]) as ViewStyle
        }
        disabled={
          signDocHelper.signDocWrapper == null ||
          memoConfig.error != null ||
          feeConfig.error != null
        }
        loading={isApproving}
        onPress={async () => {
          const wrapper = signDocHelper.signDocWrapper;
          if (!wrapper || approving.current) return;
          approving.current = true;
          setIsApproving(true);
          try {
            await approveCapturedSignRequest(
              signInteractionStore,
              captured,
              wrapper,
              () => {
                if (closed.current) throw new Error("interaction_closed");
                validateOwner();
              },
              undefined,
              async (signDoc, key, validate) => {
                setShowLedgerGuide(true);
                try {
                  return await signWithCosmosLedger(
                    signDoc,
                    key,
                    validate,
                    selectLedgerDevice
                  );
                } finally {
                  setShowLedgerGuide(false);
                }
              }
            );
          } catch (error) {
            if (
              !closed.current &&
              !(error instanceof LedgerPairingCancelled) &&
              signInteractionStore.waitingData?.id === captured.id
            ) {
              Alert.alert(
                "Unable to sign",
                error instanceof Error ? error.message : "Signing failed"
              );
            }
          } finally {
            approving.current = false;
            setIsApproving(false);
          }
        }}
      />
      <LedgerTransectionGuideModel
        isOpen={showLedgerGuide}
        close={() => setShowLedgerGuide(false)}
      />
    </CardModal>
  );
});
