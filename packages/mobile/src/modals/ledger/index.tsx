import React, { FunctionComponent, useEffect, useRef, useState } from "react";
import { CardModal } from "../card";
import {
  AppState,
  AppStateStatus,
  Image,
  Linking,
  Platform,
  Text,
  View,
  ViewStyle,
} from "react-native";
import { useStyle } from "styles/index";
import { useStore } from "stores/index";
import { observer } from "mobx-react-lite";
import { State } from "react-native-ble-plx";
import TransportBLE, {
  bleManager,
} from "@ledgerhq/react-native-hw-transport-ble";
import { getLastUsedLedgerDeviceId } from "utils/ledger";
import { useUnmount } from "hooks/use-unmount";
import LottieView from "lottie-react-native";
import { Button } from "components/button";
import { BlurButton } from "components/new/button/blur-button";
import { CheckIcon } from "components/new/icon/check";
import { LedgerErrorView } from "./ledger-error-view";
import { LedgerNanoBLESelector } from "./ledger-selector";
import Toast from "react-native-toast-message";
import { DOCS_URL } from "../../config";

enum BLEPermissionGrantStatus {
  NotInit = "notInit",
  Failed = "failed",
  // When it failed but need to try again.
  // For example, when the bluetooth permission is turned off, but user allows the permission in the app setting page and return to the app.
  FailedAndRetry = "failed-and-retry",
  Granted = "granted",
}

export enum BluetoothMode {
  Ledger = "Ledger",
  Device = "DeviceLedger",
  Connecting = "ConnectingLedger",
  Pairing = "PairingLedger",
  Paired = "PairedLedger",
}

export const LedgerGranterModal: FunctionComponent<{
  isOpen: boolean;
  close: () => void;
  onSelectDevice?: (deviceId: string) => Promise<void>;
  probeConnection?: boolean;
}> = observer(({ isOpen, close, onSelectDevice, probeConnection = true }) => {
  const { ledgerInitStore } = useStore();

  const style = useStyle();

  const resumed = useRef(false);
  const pairing = useRef(false);
  const [isBLEAvailable, setIsBLEAvailable] = useState(false);
  const [mainContent, setMainContent] = useState<string>(
    "press and hold two buttons at the same time and enter your pin"
  );
  const [pairingText, setIsPairingText] = useState<string>(
    "Waiting for bluetooth signal..."
  );
  const [paired, setIsPaired] = useState<boolean>(false);
  const [isFinding, setIsFinding] = useState(false);

  const [devices, setDevices] = useState<
    {
      id: string;
      name: string;
    }[]
  >([]);

  const [errorOnListen, setErrorOnListen] = useState<string | undefined>();

  const [permissionStatus, setPermissionStatus] =
    useState<BLEPermissionGrantStatus>(() => {
      if (Platform.OS === "android") {
        // If android, there is need to request the permission.
        // You should ask for the permission on next effect.
        return BLEPermissionGrantStatus.Granted;
      } else {
        // If not android, there is no need to request the permission
        return BLEPermissionGrantStatus.Granted;
      }
    });
  const [bluetoothMode, setBluetoothMode] = useState<BluetoothMode>(
    BluetoothMode.Ledger
  );

  useEffect(() => {
    if (!probeConnection) return;
    // If this modal appears, it's probably because there was a problem with the ledger connection.
    // Ledger transport library for BLE seems to cache the transport internally.
    // But this can be small problem when the ledger connection is failed.
    // So, when this modal appears, try to disconnect the bluetooth connection for nano X.
    getLastUsedLedgerDeviceId().then((deviceId) => {
      if (deviceId) {
        TransportBLE.disconnect(deviceId);
      }
    });
  }, [probeConnection]);

  useUnmount(() => {
    // When the modal is closed without resuming, abort all the ledger init interactions.
    if (!onSelectDevice && !resumed.current) {
      ledgerInitStore.abortAll();
    }
    pairing.current = false;

    setBluetoothMode(BluetoothMode.Ledger);
    setIsPairingText("Waiting for bluetooth signal...");
    setMainContent(
      "press and hold two buttons at the same time and enter your pin"
    );
    setIsPaired(false);
  });

  useEffect(() => {
    const subscription = bleManager.onStateChange((newState) => {
      if (newState === State.PoweredOn) {
        setIsBLEAvailable(true);
      } else {
        setIsBLEAvailable(false);
      }
    }, true);

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    const listener = (state: AppStateStatus) => {
      if (
        state === "active" &&
        permissionStatus === BLEPermissionGrantStatus.Failed
      ) {
        // When the app becomes active, the user may have granted permission on the setting page, so request the grant again.
        setPermissionStatus(BLEPermissionGrantStatus.FailedAndRetry);
      }
    };

    const callback = AppState.addEventListener("change", listener);

    return () => {
      callback.remove();
    };
  }, [permissionStatus]);

  useEffect(() => {
    let unsubscriber: (() => void) | undefined;
    setErrorOnListen(undefined);

    if (
      isBLEAvailable &&
      permissionStatus === BLEPermissionGrantStatus.Granted
    ) {
      setIsFinding(true);

      (async () => {
        let _devices: {
          id: string;
          name: string;
        }[] = devices.slice();

        unsubscriber = TransportBLE.listen({
          complete: () => {
            setIsFinding(false);
          },
          next: (e: { type: string; descriptor: any }) => {
            if (e.type === "add") {
              const device = e.descriptor;
              const isDevice = !_devices.find((d) => d.id === device.id);

              if (isDevice) {
                _devices = [
                  ..._devices,
                  {
                    id: device.id,
                    name: device.name,
                  },
                ];
                setDevices(_devices);
                setMainContent("Choose a wallet to connect");
                setBluetoothMode(BluetoothMode.Device);
              }
            }
          },
          error: (e?: Error | any) => {
            console.log("Ledger:Exception", e);
            if (!e) {
              setErrorOnListen("Unknown error");
            } else {
              if ("message" in e && typeof e.message === "string") {
                setErrorOnListen(e.message);
              } else if ("toString" in e) {
                setErrorOnListen(e.toString());
              } else {
                setErrorOnListen("Unknown error");
              }
            }
            setIsFinding(false);
          },
        }).unsubscribe;
      })();
    } else {
      setDevices([]);
      setIsPairingText("Waiting for bluetooth signal...");
      setMainContent(
        "press and hold two buttons at the same time and enter your pin"
      );
      setBluetoothMode(BluetoothMode.Ledger);
      setIsFinding(false);
    }

    return () => {
      if (unsubscriber) {
        unsubscriber();
      }
    };
  }, [isBLEAvailable, permissionStatus]);

  const decideLedgerImage = (bluetoothMode: BluetoothMode) => {
    switch (bluetoothMode) {
      case BluetoothMode.Ledger:
        return require("assets/image/ledger/ledger.png");

      case BluetoothMode.Device:
        return require("assets/image/ledger/device-ledger.png");

      case BluetoothMode.Connecting:
        return require("assets/image/ledger/connecting-ledger.png");

      case BluetoothMode.Pairing:
        return require("assets/image/ledger/pairing-ledger.png");

      case BluetoothMode.Paired:
        return require("assets/image/ledger/paired-ledger.png");
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <CardModal
      isOpen={isOpen}
      title="Pair hardware wallet to continue"
      close={() => close()}
    >
      {isFinding ? (
        <View
          style={[
            style.flatten([
              "justify-center",
              "items-center",
              "margin-bottom-24",
            ]) as ViewStyle,
            { height: 52 },
          ]}
        >
          <Image
            source={decideLedgerImage(bluetoothMode)}
            style={{
              height: 52,
              width: 292,
              aspectRatio: 2.977,
              position: "absolute",
            }}
            resizeMode="contain"
            fadeDuration={0}
          />

          <View
            style={[
              style.flatten(["flex-row", "margin-left-4"]) as ViewStyle,
              { width: 290 },
            ]}
          >
            {BluetoothMode.Ledger == bluetoothMode ||
            BluetoothMode.Pairing == bluetoothMode ? (
              <React.Fragment>
                <LottieView
                  source={require("assets/lottie/single_button.json")}
                  autoPlay
                  speed={2}
                  loop={true}
                  style={style.flatten(["height-44"]) as ViewStyle}
                />
                <LottieView
                  source={require("assets/lottie/single_button.json")}
                  autoPlay
                  speed={2}
                  loop={true}
                  style={[
                    style.flatten(["height-44"]) as ViewStyle,
                    { marginLeft: Platform.OS === "android" ? 37 : 24.5 },
                  ]}
                />
              </React.Fragment>
            ) : (
              <View style={style.flatten(["height-44"]) as ViewStyle} />
            )}
          </View>
        </View>
      ) : undefined}
      {isBLEAvailable &&
      permissionStatus === BLEPermissionGrantStatus.Granted ? (
        <React.Fragment>
          {!errorOnListen && bluetoothMode == BluetoothMode.Ledger ? (
            <Text
              style={
                style.flatten([
                  "body3",
                  "color-dark",
                  "text-center",
                ]) as ViewStyle
              }
            >
              To unlock your ledger device,
            </Text>
          ) : null}
          {!errorOnListen && mainContent ? (
            <Text
              style={
                style.flatten([
                  "body3",
                  "color-dark",
                  "text-center",
                  "margin-bottom-24",
                ]) as ViewStyle
              }
            >
              {mainContent}
            </Text>
          ) : null}

          {!errorOnListen && bluetoothMode !== BluetoothMode.Device ? (
            <View style={style.flatten(["items-center"]) as ViewStyle}>
              <BlurButton
                text={pairingText}
                backgroundBlur={false}
                leftIcon={
                  paired ? <CheckIcon color="#151a1a" size={14} /> : null
                }
                leftIconStyle={style.flatten(["margin-right-8"]) as ViewStyle}
                textStyle={
                  style.flatten(["text-caption2", "color-dark"]) as ViewStyle
                }
                containerStyle={
                  style.flatten(
                    ["padding-x-12"],
                    [
                      paired
                        ? "background-color-vibrant-green-500"
                        : "background-color-gray-100",
                    ]
                  ) as ViewStyle
                }
              />
            </View>
          ) : null}
          {errorOnListen ? <LedgerErrorView text={errorOnListen} /> : null}
          {(BluetoothMode.Ledger == bluetoothMode ||
            BluetoothMode.Pairing == bluetoothMode) &&
          !errorOnListen ? (
            <Button
              text="Stuck? Read our ‘how to’ article"
              size="large"
              mode="outline"
              containerStyle={
                style.flatten([
                  "margin-top-24",
                  "border-color-gray-200",
                  "border-radius-32",
                ]) as ViewStyle
              }
              textStyle={style.flatten(["color-dark", "body3"]) as ViewStyle}
              onPress={() =>
                Linking.canOpenURL(
                  `${DOCS_URL}/get-started#connect-ledger`
                ).then((supported) => {
                  if (supported) {
                    Linking.openURL(`${DOCS_URL}/get-started#connect-ledger`);
                  } else {
                    Toast.show({
                      type: "error",
                      text1: "Unable to Open Browser",
                    });
                  }
                })
              }
            />
          ) : null}
          {bluetoothMode == BluetoothMode.Device &&
            devices.map((device) => {
              return (
                <LedgerNanoBLESelector
                  key={device.id}
                  deviceId={device.id}
                  name={device.name}
                  probeConnection={probeConnection}
                  setMainContent={setMainContent}
                  setBluetoothMode={setBluetoothMode}
                  setIsPairingText={setIsPairingText}
                  setIsPaired={setIsPaired}
                  onBeginPairing={() => {
                    if (pairing.current) return false;
                    pairing.current = true;
                    return true;
                  }}
                  onPairingFailed={() => {
                    pairing.current = false;
                  }}
                  onCanResume={async () => {
                    if (onSelectDevice) {
                      await onSelectDevice(device.id);
                      return;
                    }
                    resumed.current = true;
                    await ledgerInitStore.resumeAll(device.id);
                  }}
                />
              );
            })}
        </React.Fragment>
      ) : (
        <Text
          style={
            style.flatten([
              "subtitle3",
              "color-dark",
              "text-center",
              "margin-y-20",
            ]) as ViewStyle
          }
        >
          Please turn on Bluetooth
        </Text>
      )}
    </CardModal>
  );
});
