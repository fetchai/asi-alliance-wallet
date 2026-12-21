import React, { FunctionComponent, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react-lite";
import {
  AmountConfig,
  FeeConfig,
  MemoConfig,
  RecipientConfig,
  SendGasConfig,
  useGasSimulator,
} from "@keplr-wallet/hooks";
import { DenomHelper } from "@keplr-wallet/common";
import { AsyncKVStore } from "../../common";
import { useStore } from "stores/index";
import { Text, TextStyle, View, ViewStyle } from "react-native";
import { useStyle } from "styles/index";
import { Button } from "components/button";
import {
  NavigationProp,
  ParamListBase,
  RouteProp,
  useNavigation,
  useRoute,
} from "@react-navigation/native";
import { Buffer } from "buffer/";
import { AddressInputCard } from "components/new/card-view/address-card";
import { BlurButton } from "components/new/button/blur-button";
import { CoinPretty, Dec, DecUtils, Int } from "@keplr-wallet/unit";
import { MemoInputView } from "components/new/card-view/memo-input";
import { useSmartNavigation } from "navigation/smart-navigation";
import { useNetInfo } from "@react-native-community/netinfo";
import Toast from "react-native-toast-message";
import { TransactionModal } from "modals/transaction";
import { txnTypeKey, txType } from "components/new/txn-status.tsx";
import { TransactionFeeModel } from "components/new/fee-modal/transection-fee-modal";
import { GearIcon } from "components/new/icon/gear-icon";
import { IconButton } from "components/new/button/icon";
import { useIntl } from "react-intl";
import {
  formatBalance,
  formatFiatBalance,
  removeComma,
  formatFeeAmount,
} from "utils/format/format";

interface SendConfigs {
  amountConfig: AmountConfig;
  memoConfig: MemoConfig;
  gasConfig: SendGasConfig;
  feeConfig: FeeConfig;
  recipientConfig: RecipientConfig;
}

// Self-send recipient guard. EVM chains compare the hex address; cosmos
// chains compare bech32. Both are read from the mobile account projection
// (`@keplr-wallet/stores` account base publishes `bech32Address`/
// `ethereumHexAddress`).
const isSelfSendRecipient = ({
  recipient,
  isEvm,
  bech32Address,
  ethereumHexAddress,
}: {
  recipient: string;
  isEvm: boolean;
  bech32Address?: string | null;
  ethereumHexAddress?: string | null;
}): boolean => {
  if (recipient.length === 0) {
    return false;
  }

  return (
    (bech32Address != null && recipient === bech32Address.trim()) ||
    (isEvm &&
      ethereumHexAddress != null &&
      recipient.toLowerCase() === ethereumHexAddress.trim().toLowerCase())
  );
};

export const SendPhase2: FunctionComponent<{
  sendConfigs: SendConfigs;
  setIsNext: any;
  isMaxAmount: boolean;
}> = observer(({ sendConfigs, setIsNext, isMaxAmount }) => {
  const {
    chainStore,
    accountStore,
    priceStore,
    analyticsStore,
    activityStore,
    queriesStore,
  } = useStore();

  const [txnHash, setTxnHash] = useState<string>("");
  const [openModal, setOpenModal] = useState(false);
  const [showFeeModal, setFeeModal] = useState(false);

  const route = useRoute<
    RouteProp<
      Record<
        string,
        {
          chainId?: string;
          currency?: string;
          recipient?: string;
        }
      >,
      string
    >
  >();

  const style = useStyle();
  const intl = useIntl();

  const smartNavigation = useSmartNavigation();
  const navigation = useNavigation<NavigationProp<ParamListBase>>();

  const chainId = route.params.chainId
    ? route.params.chainId
    : chainStore.current.chainId;

  const account = accountStore.getAccount(chainId);
  const chain = chainStore.getChain(chainId);

  const spendableBalances = queriesStore
    .get(chainId)
    .cosmos.querySpendableBalances.getQueryBech32Address(account.bech32Address)
    .balances?.find(
      (bal) =>
        sendConfigs.amountConfig.sendCurrency.coinMinimalDenom ===
        bal.currency.coinMinimalDenom
    );
  const balance = spendableBalances
    ? spendableBalances
    : new CoinPretty(sendConfigs.amountConfig.sendCurrency, new Int(0));

  useEffect(() => {
    if (!isMaxAmount) return;
    const fee = sendConfigs.feeConfig.fee;
    if (!fee) return;
    try {
      const maxAmount = balance.sub(fee);
      if (maxAmount.toDec().isNegative()) return;
      sendConfigs.amountConfig.setAmount(
        removeComma(maxAmount.shrink(true).hideDenom(true).toString())
      );
    } catch {
      // fee and send currency differ (e.g. CW20 send); cannot adjust
    }
  }, [
    isMaxAmount,
    sendConfigs.feeConfig.fee,
    sendConfigs.feeConfig.feeType,
    balance,
  ]);

  const gasSimulatorKey = useMemo(() => {
    if (sendConfigs.amountConfig.sendCurrency) {
      const denomHelper = new DenomHelper(
        sendConfigs.amountConfig.sendCurrency.coinMinimalDenom
      );
      if (denomHelper.type !== "native") {
        if (denomHelper.type === "cw20") {
          return `${denomHelper.type}/${denomHelper.contractAddress}`;
        }
        return denomHelper.type;
      }
    }
    return "native";
  }, [sendConfigs.amountConfig.sendCurrency]);

  const gasSimulator = useGasSimulator(
    new AsyncKVStore("gas-simulator.main.send"),
    chainStore,
    chainId,
    sendConfigs.gasConfig,
    sendConfigs.feeConfig,
    gasSimulatorKey,
    () => {
      if (!sendConfigs.amountConfig.sendCurrency) {
        throw new Error("Send currency not set");
      }
      if (
        sendConfigs.amountConfig.error != null ||
        sendConfigs.recipientConfig.error != null
      ) {
        throw new Error("Not ready to simulate tx");
      }
      return account.makeSendTokenTx(
        sendConfigs.amountConfig.amount,
        sendConfigs.amountConfig.sendCurrency,
        sendConfigs.recipientConfig.recipient
      );
    }
  );

  const netInfo = useNetInfo();
  const networkIsConnected =
    typeof netInfo.isConnected !== "boolean" || netInfo.isConnected;

  const convertToUsd = (currency: any) => {
    const value = priceStore.calculatePrice(currency);
    return value ? formatFiatBalance(value) : undefined;
  };

  const decimals = sendConfigs.amountConfig.sendCurrency.coinDecimals;

  const isEvm = chainStore.isEvmOrEthermintLikeChain(chainId);
  const feePrice = sendConfigs.feeConfig.fee;

  const usdValue = () => {
    try {
      const amountConfig = sendConfigs.amountConfig;
      const sendCurrency = amountConfig.sendCurrency;
      let dec = new Dec(amountConfig.amount ? amountConfig.amount : "0");
      dec = dec.mul(DecUtils.getTenExponentNInPrecisionRange(decimals));
      const amountInNumber = dec.truncate().toString();

      return convertToUsd(
        amountConfig
          ? new CoinPretty(amountConfig.sendCurrency, new Int(amountInNumber))
          : new CoinPretty(sendCurrency, new Int(0))
      );
    } catch (e) {
      console.log("Error:SendPhase:2", e);
      return undefined;
    }
  };

  function getAmountCoinPretty(): CoinPretty {
    const amountConfig = sendConfigs.amountConfig;
    let dec = new Dec(amountConfig.amount ? amountConfig.amount : "0");
    dec = dec.mul(DecUtils.getTenExponentNInPrecisionRange(decimals));
    const amountInNumber = dec.truncate().toString();
    return new CoinPretty(amountConfig.sendCurrency, new Int(amountInNumber));
  }

  useEffect(() => {
    if (sendConfigs.feeConfig.feeCurrency && !sendConfigs.feeConfig.fee) {
      sendConfigs.feeConfig.setFeeType("average");
    }
  }, [
    sendConfigs.feeConfig,
    sendConfigs.feeConfig.feeCurrency,
    sendConfigs.feeConfig.fee,
  ]);

  useEffect(() => {
    if (route.params.recipient) {
      sendConfigs.recipientConfig.setRawRecipient(route.params.recipient);
    }
  }, [route.params.recipient, sendConfigs.recipientConfig]);

  const sendConfigError =
    sendConfigs.recipientConfig.error ??
    sendConfigs.amountConfig.error ??
    sendConfigs.memoConfig.error ??
    sendConfigs.gasConfig.error ??
    sendConfigs.feeConfig.error;
  const txStateIsValid = sendConfigError == null;
  const recipient = sendConfigs.recipientConfig.recipient?.trim() ?? "";
  const hasNoRecipientError = sendConfigs.recipientConfig.error == null;
  const isSelfSend =
    hasNoRecipientError &&
    isSelfSendRecipient({
      recipient,
      isEvm,
      bech32Address: account.bech32Address,
      ethereumHexAddress: account.ethereumHexAddress,
    });

  async function onSubmit() {
    if (!networkIsConnected) {
      Toast.show({
        type: "error",
        text1: "No Internet Connection",
      });
      return;
    }
    if (activityStore.getPendingTxnTypes[txnTypeKey.send]) {
      Toast.show({
        type: "error",
        text1: `${txType[txnTypeKey.send]} In Progress`,
      });
      return;
    }

    if (account.isReadyToSendTx && txStateIsValid) {
      try {
        const stdFee = sendConfigs.feeConfig.toStdFee();

        analyticsStore.logEvent("send_txn_click", { pageName: "Send" });
        const tx = account.makeSendTokenTx(
          sendConfigs.amountConfig.amount,
          sendConfigs.amountConfig.sendCurrency,
          sendConfigs.recipientConfig.recipient
        );
        await tx.send(
          stdFee,
          sendConfigs.memoConfig.memo,
          {
            preferNoSetFee: true,
            preferNoSetMemo: true,
          },
          {
            onBroadcasted: (txHash) => {
              setTxnHash(Buffer.from(txHash).toString("hex"));
              setOpenModal(true);
              analyticsStore.logEvent("send_txn_broadcasted", {
                chainId,
                chainName: chain.chainName,
                feeType: sendConfigs.feeConfig.feeType,
              });
            },
          }
        );
      } catch (e) {
        if (
          e?.message === "Request rejected" ||
          e?.message === "Transaction rejected"
        ) {
          Toast.show({
            type: "error",
            text1: "Transaction Rejected",
          });
          return;
        } else {
          Toast.show({
            type: "error",
            text1: e?.message,
          });
        }
        console.log(e);
        navigation.navigate("Home", {});
        analyticsStore.logEvent("send_txn_broadcasted_fail", {
          chainId,
          chainName: chain.chainName,
          feeType: sendConfigs.feeConfig.feeType,
          message: e?.message ?? "",
        });
      }
    }
  }

  return (
    <React.Fragment>
      <View style={style.flatten(["height-page-pad"]) as ViewStyle} />
      <View
        style={
          style.flatten([
            "flex-row",
            "border-width-1",
            "border-color-gray-100",
            "border-radius-12",
            "padding-x-14",
            "padding-y-10",
            "items-center",
            "background-color-gray-5",
          ]) as ViewStyle
        }
      >
        <View style={style.flatten(["flex-3", "justify-center"]) as ViewStyle}>
          {usdValue() ? (
            <Text style={style.flatten(["color-dark", "body3"]) as ViewStyle}>
              {usdValue()} {`${priceStore.defaultVsCurrency.toUpperCase()}`}
            </Text>
          ) : null}
          <Text
            style={
              style.flatten(["color-gray-300", "text-caption2"]) as ViewStyle
            }
          >
            {formatBalance(getAmountCoinPretty())}
          </Text>
        </View>
        <BlurButton
          text={"Edit"}
          borderRadius={32}
          backgroundBlur={false}
          containerStyle={
            style.flatten([
              "border-width-1",
              "border-color-gray-100",
            ]) as ViewStyle
          }
          textStyle={
            style.flatten(["padding-x-14", "body3", "color-dark"]) as ViewStyle
          }
          disable={activityStore.getPendingTxnTypes[txnTypeKey.send]}
          onPress={() => setIsNext(false)}
        />
      </View>

      <View style={style.flatten(["margin-y-20"]) as ViewStyle}>
        <AddressInputCard
          backgroundContainerStyle={
            style.flatten(["margin-bottom-card-gap"]) as ViewStyle
          }
          label="Recipient"
          placeholderText="Wallet address"
          recipientConfig={sendConfigs.recipientConfig}
          memoConfig={sendConfigs.memoConfig}
          pageName="Send"
          buttonDisable={activityStore.getPendingTxnTypes[txnTypeKey.send]}
          editable={!activityStore.getPendingTxnTypes[txnTypeKey.send]}
        />
        <MemoInputView
          label="Memo"
          placeholderText="Optional"
          memoConfig={sendConfigs.memoConfig}
          error={sendConfigs.memoConfig.error?.message}
          editable={!activityStore.getPendingTxnTypes[txnTypeKey.send]}
        />
      </View>
      <View
        style={
          style.flatten([
            "flex-row",
            "justify-between",
            "items-center",
            "margin-y-12",
          ]) as ViewStyle
        }
      >
        <Text style={style.flatten(["body3", "color-gray-300"]) as ViewStyle}>
          Transaction fee:
        </Text>
        <View
          style={style.flatten([
            "flex-row",
            "items-center",
            "flex-1",
            "justify-end",
          ])}
        >
          <Text
            numberOfLines={1}
            style={
              style.flatten([
                "body3",
                "color-dark",
                "margin-x-6",
                "flex-shrink-1",
              ]) as TextStyle
            }
          >
            {feePrice
              ? formatFeeAmount(feePrice.hideIBCMetadata(true), isEvm)
              : ""}
          </Text>
          <IconButton
            backgroundBlur={false}
            icon={
              <GearIcon
                color={
                  activityStore.getPendingTxnTypes[txnTypeKey.send]
                    ? "#DCDCE3"
                    : "#151a1a"
                }
              />
            }
            iconStyle={
              style.flatten([
                "width-32",
                "height-32",
                "items-center",
                "justify-center",
                "border-width-1",
                "border-color-gray-100",
              ]) as ViewStyle
            }
            disable={activityStore.getPendingTxnTypes[txnTypeKey.send]}
            onPress={() => setFeeModal(true)}
          />
        </View>
      </View>
      {sendConfigs.feeConfig.error ? (
        <Text
          style={
            style.flatten([
              "text-caption1",
              "color-red-250",
              "margin-top-8",
            ]) as ViewStyle
          }
        >
          {sendConfigs.feeConfig.error.message == "insufficient fee"
            ? "Insufficient available balance for transaction fee"
            : sendConfigs.feeConfig.error.message}
        </Text>
      ) : null}
      {isSelfSend ? (
        <View
          style={{
            marginTop: 8,
            padding: 12,
            borderWidth: 1,
            borderColor: "rgba(255, 193, 7, 0.4)",
            borderRadius: 8,
            backgroundColor: "rgba(255, 193, 7, 0.15)",
          }}
        >
          <Text
            style={style.flatten(["text-caption1", "color-dark"]) as ViewStyle}
          >
            {intl.formatMessage({
              id: "send.self-send-warning",
              defaultMessage:
                "You are sending to your own address. Only fees will be deducted.",
            })}
          </Text>
        </View>
      ) : null}
      <View style={style.flatten(["flex-1"])} />
      <Button
        text="Review Transaction"
        size="large"
        containerStyle={
          {
            ...style.flatten([
              "border-radius-64",
              "margin-top-20",
              "background-color-dark",
            ]),
          } as ViewStyle
        }
        textStyle={
          style.flatten(["body2", "font-normal", "color-white"]) as ViewStyle
        }
        disabled={
          !account.isReadyToSendTx ||
          !txStateIsValid ||
          activityStore.getPendingTxnTypes[txnTypeKey.send]
        }
        loading={activityStore.getPendingTxnTypes[txnTypeKey.send]}
        onPress={onSubmit}
      />
      <View style={style.flatten(["height-page-pad"]) as ViewStyle} />
      <TransactionModal
        isOpen={openModal}
        close={() => {
          setOpenModal(false);
        }}
        txnHash={txnHash}
        chainId={chainId}
        onHomeClick={() => {
          smartNavigation.navigateSmart("Home", {});
        }}
        onTryAgainClick={onSubmit}
      />
      <TransactionFeeModel
        isOpen={showFeeModal}
        close={() => setFeeModal(false)}
        title={"Transaction fee"}
        feeConfig={sendConfigs.feeConfig}
        gasConfig={sendConfigs.gasConfig}
        gasSimulator={gasSimulator}
      />
    </React.Fragment>
  );
});
