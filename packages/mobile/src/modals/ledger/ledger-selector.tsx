import { Ledger, LedgerApp } from "@keplr-wallet/background";
import React, { FunctionComponent, useState } from "react";
import { useStyle } from "styles/index";
import { BluetoothMode } from ".";
import { StyleSheet, ViewStyle } from "react-native";
import { BlurButton } from "components/new/button/blur-button";
import TransportBLE from "@ledgerhq/react-native-hw-transport-ble";
import { KeplrError as WalletError } from "@keplr-wallet/router";
import {
  ErrCodeAppNotInitialised,
  ErrCodeDeviceLocked,
  ErrFailedInit,
  ErrModuleLedgerSign,
} from "@keplr-wallet/background/build/ledger/types";

export const LedgerNanoBLESelector: FunctionComponent<{
  deviceId: string;
  name: string;
  probeConnection: boolean;
  setMainContent: any;
  setBluetoothMode: any;
  setIsPairingText: any;
  setIsPaired: any;

  onCanResume: () => Promise<void>;
  onBeginPairing: () => boolean;
  onPairingFailed: () => void;
}> = ({
  deviceId,
  name,
  probeConnection,
  onCanResume,
  onBeginPairing,
  onPairingFailed,
  setMainContent,
  setBluetoothMode,
  setIsPairingText,
  setIsPaired,
}) => {
  const style = useStyle();

  const [isConnecting, setIsConnecting] = useState(false);

  const testLedgerConnection = async () => {
    if (!onBeginPairing()) return;
    try {
      if (!probeConnection) {
        await onCanResume();
        return;
      }
      setIsPaired(false);
      setIsConnecting(true);
      setMainContent("");
      setBluetoothMode(BluetoothMode.Connecting);
      setIsPairingText(`Connecting to ${name}`);
      const ledger = await Ledger.init(
        () => TransportBLE.open(deviceId),
        undefined,
        LedgerApp.Cosmos,
        "Cosmos"
      );
      setMainContent(
        "Open Cosmos app on your ledger and pair with ASI Alliance Wallet"
      );
      setBluetoothMode(BluetoothMode.Pairing);
      setIsPairingText("Waiting to pair...");
      setTimeout(function () {
        setIsPaired(true);
        setBluetoothMode(BluetoothMode.Paired);
        setIsPairingText(`Paired with ${name}`);
      }, 2000);
      await ledger.close();
      await onCanResume();
    } catch (e) {
      onPairingFailed();
      if (e instanceof WalletError && e.module === ErrModuleLedgerSign) {
        setBluetoothMode(BluetoothMode.Device);
        if (e.code === ErrFailedInit) {
          setMainContent(
            "press and hold two buttons at the same time and enter your pin"
          );
          setIsConnecting(false);
        } else if (e.code === ErrCodeAppNotInitialised) {
          setMainContent(
            "Open Cosmos app on your ledger and pair with ASI Alliance Wallet"
          );
          setIsConnecting(false);
        } else if (e.code === ErrCodeDeviceLocked) {
          setMainContent(`Please unlock ledger ${name}`);
          setIsConnecting(false);
        }
      } else {
        setMainContent(`Please unlock ledger ${name}`);
        setIsConnecting(false);
      }
      await TransportBLE.disconnect(deviceId);
    }
  };

  return !isConnecting ? (
    <BlurButton
      text={name}
      backgroundBlur={false}
      borderRadius={12}
      textStyle={style.flatten(["color-dark"]) as ViewStyle}
      containerStyle={StyleSheet.flatten<ViewStyle>([
        style.flatten(["padding-12", "margin-bottom-6"]),
        { backgroundColor: "#f6f6f6" },
      ])}
      onPress={async () => {
        await testLedgerConnection();
      }}
    />
  ) : null;
};
