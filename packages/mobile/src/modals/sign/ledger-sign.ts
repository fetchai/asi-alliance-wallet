import TransportBLE from "@ledgerhq/react-native-hw-transport-ble";
import { Ledger, LedgerApp } from "@keplr-wallet/background";
import type { BIP44HDPath, PlainObject } from "@keplr-wallet/background";
import {
  ErrFailedInit,
  ErrModuleLedgerSign,
  ErrPublicKeyUnmatched,
} from "@keplr-wallet/background/build/ledger/types";
import { serializeSignDoc, SignDocWrapper } from "@keplr-wallet/cosmos";
import { KeplrError } from "@keplr-wallet/router";
import {
  getLastUsedLedgerDeviceId,
  setLastUsedLedgerDeviceId,
} from "../../utils/ledger";

export class LedgerPairingCancelled extends Error {}

function connectCosmosLedger(deviceId: string): Promise<Ledger> {
  return Ledger.init(
    () => TransportBLE.open(deviceId),
    undefined,
    LedgerApp.Cosmos,
    "Cosmos"
  );
}

async function withCosmosLedger<T>(
  deviceId: string,
  use: (ledger: Ledger) => Promise<T>
): Promise<T> {
  const ledger = await connectCosmosLedger(deviceId);
  try {
    return await use(ledger);
  } finally {
    await ledger.close();
  }
}

export function getCosmosLedgerPublicKey(
  deviceId: string,
  path: BIP44HDPath
): Promise<Uint8Array> {
  return withCosmosLedger(deviceId, (ledger) =>
    ledger.getPublicKey(LedgerApp.Cosmos, path)
  );
}

export async function commitSelectedLedgerDevice(
  deviceId: string,
  attemptId: number,
  attempt: {
    id: number;
    started: boolean;
    committing: boolean;
    path: BIP44HDPath;
  },
  isCurrent: () => boolean,
  create: (pubKey: Uint8Array) => Promise<void>
): Promise<boolean> {
  if (attempt.id !== attemptId || !isCurrent() || attempt.started) return false;
  attempt.started = true;
  const pubKey = await getCosmosLedgerPublicKey(deviceId, attempt.path);
  if (!isCurrent()) return false;
  attempt.committing = true;
  await create(pubKey);
  return true;
}

export async function signWithCosmosLedger(
  wrapper: SignDocWrapper,
  key: { pubKey: Uint8Array; keyInsensitive: PlainObject },
  validate: () => void,
  selectDevice: () => Promise<string | undefined>
): Promise<Uint8Array> {
  if (wrapper.mode !== "amino")
    throw new Error("Cosmos Ledger requires Amino signing");

  const path = key.keyInsensitive["bip44Path"] as
    | Partial<BIP44HDPath>
    | undefined;
  if (
    typeof path?.account !== "number" ||
    typeof path.change !== "number" ||
    typeof path.addressIndex !== "number" ||
    [path.account, path.change, path.addressIndex].some(
      (value) => !Number.isSafeInteger(value) || value < 0
    )
  ) {
    throw new Error("Invalid Ledger account path");
  }
  const bip44Path = {
    account: path.account,
    change: path.change,
    addressIndex: path.addressIndex,
  };
  const bytes = serializeSignDoc(wrapper.aminoSignDoc);
  const deviceId = await getLastUsedLedgerDeviceId();
  let ledger: Ledger | undefined;
  validate();
  if (deviceId) {
    try {
      ledger = await connectCosmosLedger(deviceId);
    } catch (error) {
      if (
        !(error instanceof KeplrError) ||
        error.module !== ErrModuleLedgerSign ||
        error.code !== ErrFailedInit
      ) {
        throw error;
      }
      validate();
      // A failed BLE open can leave a cached connection in the transport.
      await TransportBLE.disconnect(deviceId).catch(() => undefined);
    }
  }

  let selectedDeviceId: string | undefined;
  if (!ledger) {
    validate();
    selectedDeviceId = await selectDevice();
    if (!selectedDeviceId) throw new LedgerPairingCancelled();
    validate();
    ledger = await connectCosmosLedger(selectedDeviceId);
  }

  try {
    validate();
    const publicKey = await ledger.getPublicKey(LedgerApp.Cosmos, bip44Path);
    validate();
    if (
      key.pubKey.length !== publicKey.length ||
      !publicKey.every((value, index) => value === key.pubKey[index])
    ) {
      throw new KeplrError(
        ErrModuleLedgerSign,
        ErrPublicKeyUnmatched,
        "Unmatched public key"
      );
    }
    if (selectedDeviceId) {
      await setLastUsedLedgerDeviceId(selectedDeviceId);
      validate();
    }
    return await ledger.sign(bip44Path, bytes);
  } finally {
    await ledger.close();
  }
}
