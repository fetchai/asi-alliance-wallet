import React, { FunctionComponent, useRef, useState } from "react";
import { FullScreenCameraView } from "components/camera";
import { useSmartNavigation } from "navigation/smart-navigation";
import { useStore } from "stores/index";
import { RouteProp, useRoute } from "@react-navigation/native";
import {
  AddressBookConfigMap,
  AddressBookData,
  RegisterConfig,
} from "@keplr-wallet/hooks";
import {
  parseQRCodeDataForImportFromExtension,
  importFromExtension,
  registerExportedAddressBooks,
  registerExportedKeyRingDatas,
} from "utils/import-from-extension";
import { AsyncKVStore } from "../../../common";
import { BarcodeScanningResult } from "expo-camera";
import { restoreAndroidStatusBarAfterCamera } from "utils/android-status-bar";

export * from "./intro";
export * from "./set-password";

export interface QRCodeSharedData {
  // The uri for the wallet connect
  wcURI: string;
  // The temporary password for encrypt/descrypt the key datas.
  // This must not be shared the other than the extension and mobile.
  sharedPassword: string;
}

export interface WCExportKeyRingDatasResponse {
  encrypted: {
    // ExportKeyRingData[]
    // Json format and hex encoded
    ciphertext: string;
    // Hex encoded
    iv: string;
  };
  addressBooks: { [chainId: string]: AddressBookData[] | undefined };
}

export const ImportFromExtensionScreen: FunctionComponent = () => {
  const { chainStore, keyRingStore, analyticsStore } = useStore();

  const [addressBookConfigMap] = useState(
    () => new AddressBookConfigMap(new AsyncKVStore("address_book"), chainStore)
  );

  const route = useRoute<
    RouteProp<
      Record<
        string,
        {
          registerConfig: RegisterConfig;
        }
      >,
      string
    >
  >();

  const smartNavigation = useSmartNavigation();

  const [isLoading, setIsLoading] = useState(false);
  const isLoadingRef = useRef(false);

  const onBarcodeScanned = async ({ data }: { data: string }) => {
    if (isLoadingRef.current) {
      return;
    }

    try {
      const sharedData = parseQRCodeDataForImportFromExtension(data);

      isLoadingRef.current = true;
      setIsLoading(true);

      const imported = await importFromExtension(
        sharedData,
        chainStore.chainInfosInUI.map((chainInfo) => chainInfo.chainId)
      );
      const firstWallet = imported.KeyRingDatas[0];
      if (!firstWallet) throw new Error("The export does not contain a wallet");
      analyticsStore.setUserProperties({
        registerType: "qr",
        accountType: firstWallet.type,
      });

      analyticsStore.logEvent("register_done_click", {
        pageName: "Register",
      });

      // Undo CameraView's Android status-bar chrome before leaving this screen.
      restoreAndroidStatusBarAfterCamera();

      if (keyRingStore.keyInfos.length > 0) {
        // If already has accounts,
        await registerExportedKeyRingDatas(
          keyRingStore,
          route.params.registerConfig,
          imported.KeyRingDatas,
          ""
        );

        await registerExportedAddressBooks(
          addressBookConfigMap,
          imported.addressBooks
        );

        smartNavigation.reset({
          index: 0,
          routes: [
            {
              name: "Register.End",
              params: {},
            },
          ],
        });
      } else {
        // If there is no account,
        // should set the password.
        smartNavigation.replaceSmart(
          "Register.ImportFromExtension.SetPassword",
          {
            registerConfig: route.params.registerConfig,
            exportKeyRingDatas: imported.KeyRingDatas,
            addressBooks: imported.addressBooks,
          }
        );
      }
    } catch (e) {
      console.log(e);
      isLoadingRef.current = false;
      setIsLoading(false);
      // Progress errors from animated QR frame collection are expected — stay on camera
      const msg = e?.message ?? "";
      if (
        msg.startsWith("Scanning QR:") ||
        msg.startsWith("Waiting for QR frame 0")
      ) {
        return;
      }
      smartNavigation.goBack();
    }
  };

  return (
    <FullScreenCameraView
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={(scanningResult: BarcodeScanningResult) =>
        onBarcodeScanned(scanningResult)
      }
      scannerBottomText={
        "Connect to ASI Alliance Wallet\nbrowser extension by scanning a QR code"
      }
      isLoading={isLoading}
    />
  );
};
