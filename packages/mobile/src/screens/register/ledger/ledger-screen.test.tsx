/*
  Mounted LedgerScreen regression for stale Ledger selector callbacks
  (selection-composition context).

  The real LedgerScreen component is rendered with react-test-renderer under
  the existing react-native Jest harness. Native BLE, location, device-info,
  store/navigation/style and presentational/form/modal modules are mocked at
  module boundaries so the production screen callbacks
  (onLedgerDeviceSelected, modal close guard, submit/attempt creation,
  unmount cleanup) and the real `modals/sign/ledger-sign` commit helper stay
  under test.

  Scenario: start attempt A, retain A's rendered selector callback, close A,
  start B, deliver the stale A selection, and prove it has no effect while B
  remains open/active; then select B's device exactly once with B's inputs.

  Negative control: with LEDGER_SCREEN_UNDER_TEST pointing at a
  guard-stripped copy outside the checkout, the same mounted scenario fails
  against the handler without the attempt guard, without touching product
  files.
*/

// eslint-disable-next-line import/no-extraneous-dependencies
import TestRenderer from "react-test-renderer";
import React from "react";
import { Alert } from "react-native";

const { act } = TestRenderer;

type SelectorCallback = (deviceId: string) => Promise<void>;
type PropsBag = Record<string, unknown>;

const mockRegisterConfig = {
  mode: "create",
  createLedger: jest.fn(async (..._args: unknown[]) => undefined),
};

const mockStores = {
  analyticsStore: {
    logEvent: jest.fn(),
    setUserProperties: jest.fn(),
  },
  keyRingStore: {
    keyInfos: [] as unknown[],
  },
};

const mockNavigation = {
  reset: jest.fn(),
  navigate: jest.fn(),
  push: jest.fn(),
  pop: jest.fn(),
  goBack: jest.fn(),
  setOptions: jest.fn(),
};

const mockBle = {
  open: jest.fn(async (_deviceId: string) => ({ id: "fake-transport" })),
  stateCallbacks: [] as ((state: string) => void)[],
  removeSubscription: jest.fn(),
  enable: jest.fn(),
};

const mockLedgerInit = jest.fn();

const mockSetLastUsedLedgerDeviceId = jest.fn(
  async (_deviceId: string) => undefined
);

const mockUi = {
  buttons: [] as PropsBag[],
  inputs: [] as PropsBag[],
  networkSelects: [] as PropsBag[],
};

jest.mock("@ledgerhq/react-native-hw-transport-ble", () => ({
  open: mockBle.open,
  bleManager: {
    onStateChange: (callback: (state: string) => void) => {
      mockBle.stateCallbacks.push(callback);
      return { remove: mockBle.removeSubscription };
    },
    enable: mockBle.enable,
  },
}));

jest.mock("react-native-ble-plx", () => ({
  State: {
    PoweredOn: "poweredOn",
    PoweredOff: "poweredOff",
    Unsupported: "unsupported",
  },
}));

jest.mock("expo-location", () => ({
  getCurrentPositionAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  LocationAccuracy: { Highest: "highest" },
}));

jest.mock("react-native-device-info", () => ({
  getApiLevel: jest.fn(async () => 33),
}));

jest.mock("@keplr-wallet/background", () => ({
  Ledger: {
    init: (...args: unknown[]) => mockLedgerInit(...args),
  },
  LedgerApp: { Cosmos: "Cosmos" },
}));

jest.mock("utils/ledger", () => ({
  setLastUsedLedgerDeviceId: (deviceId: string) =>
    mockSetLastUsedLedgerDeviceId(deviceId),
  getLastUsedLedgerDeviceId: jest.fn(async () => undefined),
}));

jest.mock("stores/index", () => ({
  useStore: () => mockStores,
}));

jest.mock("navigation/smart-navigation", () => ({
  useSmartNavigation: () => mockNavigation,
}));

jest.mock("@react-navigation/native", () => ({
  useRoute: () => ({ params: { registerConfig: mockRegisterConfig } }),
}));

jest.mock("styles/index", () => ({
  useStyle: () => ({
    get: (_name: string) => undefined,
    flatten: (_names: unknown, _extras?: unknown) => undefined,
  }),
}));

jest.mock("components/page", () => {
  const ReactActual = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    PageWithScrollView: (props: PropsBag) =>
      ReactActual.createElement(
        View,
        { testID: "page" },
        props["children"] as unknown
      ),
  };
});

jest.mock("components/button", () => {
  const ReactActual = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    Button: (props: PropsBag) => {
      mockUi.buttons.push(props);
      return ReactActual.createElement(View, { testID: "button" });
    },
  };
});

jest.mock("components/new/card-view/input-card", () => {
  const ReactActual = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    InputCardView: ReactActual.forwardRef((props: PropsBag, _ref: unknown) => {
      mockUi.inputs.push(props);
      return ReactActual.createElement(View, { testID: "input-card" });
    }),
  };
});

jest.mock("components/new/select-network", () => {
  const ReactActual = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    SelectNetwork: (props: PropsBag) => {
      mockUi.networkSelects.push(props);
      return ReactActual.createElement(View, { testID: "select-network" });
    },
  };
});

jest.mock("components/new/button/icon", () => ({ IconButton: () => null }));
jest.mock("components/new/icon/eye", () => ({ EyeIcon: () => null }));
jest.mock("components/new/icon/hide-eye-icon", () => ({
  HideEyeIcon: () => null,
}));
jest.mock("components/new/icon/xmark", () => ({ XmarkIcon: () => null }));
jest.mock("components/new/icon/check", () => ({ CheckIcon: () => null }));
jest.mock("components/new/password-validate/password-validate", () => ({
  PasswordValidateView: () => null,
}));
jest.mock("modals/ledger/ledger-error", () => ({
  LedgerLocationErrorModel: () => null,
}));

const GRANTER_HOST_TYPE = "ledger-granter-host" as never;

jest.mock("modals/ledger", () => {
  const ReactActual = jest.requireActual("react");
  return {
    LedgerGranterModal: (props: PropsBag) =>
      ReactActual.createElement(GRANTER_HOST_TYPE, {
        closeRef: props["close"],
        selectRef: props["onSelectDevice"],
      }),
  };
});

const screenUnderTest =
  process.env["LEDGER_SCREEN_UNDER_TEST"] !== undefined &&
  process.env["LEDGER_SCREEN_UNDER_TEST"] !== ""
    ? process.env["LEDGER_SCREEN_UNDER_TEST"]
    : "./index";
const { LedgerScreen } = jest.requireActual(screenUnderTest) as {
  LedgerScreen: React.FunctionComponent;
};

const pubKey = Uint8Array.of(2, 1, 2, 3);

function lastBy(
  rows: PropsBag[],
  predicate: (row: PropsBag) => boolean
): PropsBag {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (predicate(row)) return row;
  }
  throw new Error("No rendered control matched the predicate");
}

function continueButton(): PropsBag {
  return lastBy(mockUi.buttons, (row) => row["text"] === "Continue");
}

function granterHosts(tree: ReturnType<typeof TestRenderer.create>) {
  return tree.root.findAll(
    (node) => (node.type as string) === (GRANTER_HOST_TYPE as string)
  );
}

function readGranterCallbacks(tree: ReturnType<typeof TestRenderer.create>): {
  close: () => void;
  select: SelectorCallback;
} {
  const hosts = granterHosts(tree);
  if (hosts.length !== 1) {
    throw new Error(
      `Expected exactly one open Ledger granter, got ${hosts.length}`
    );
  }
  return {
    close: hosts[0].props["closeRef"] as () => void,
    select: hosts[0].props["selectRef"] as SelectorCallback,
  };
}

async function fillForm(name: string, password: string, networks: string[]) {
  const nameInput = lastBy(
    mockUi.inputs,
    (row) => row["label"] === "Account name"
  );
  const passwordInput = lastBy(
    mockUi.inputs,
    (row) => row["label"] === "Password"
  );
  await act(async () => {
    (nameInput["onChangeText"] as (text: string) => void)(name);
  });
  await act(async () => {
    (passwordInput["onChangeText"] as (text: string) => void)(password);
  });
  const select = lastBy(mockUi.networkSelects, () => true);
  await act(async () => {
    (select["onMultiSelectChange"] as (value: string[]) => void)(networks);
  });
}

async function pressContinue() {
  const button = continueButton();
  await act(async () => {
    (button["onPress"] as () => void)();
  });
}

describe("mounted LedgerScreen stale selector callbacks", () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockUi.buttons = [];
    mockUi.inputs = [];
    mockUi.networkSelects = [];
    mockBle.open.mockClear();
    mockBle.stateCallbacks = [];
    mockBle.removeSubscription.mockClear();
    mockLedgerInit.mockReset();
    mockSetLastUsedLedgerDeviceId.mockClear();
    mockRegisterConfig.createLedger.mockClear();
    mockStores.analyticsStore.logEvent.mockClear();
    mockStores.analyticsStore.setUserProperties.mockClear();
    mockNavigation.reset.mockClear();
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it("ignores a dismissed attempt A selection while attempt B stays open, then commits B exactly once", async () => {
    const device = {
      getPublicKey: jest.fn(async () => pubKey),
      sign: jest.fn(async () => new Uint8Array(64)),
      close: jest.fn(async () => undefined),
    };
    mockLedgerInit.mockImplementation(
      async (openTransport: () => Promise<unknown>) => {
        await openTransport();
        return device;
      }
    );

    let tree!: ReturnType<typeof TestRenderer.create>;
    await act(async () => {
      tree = TestRenderer.create(React.createElement(LedgerScreen));
    });

    // BLE becomes available, mirroring the production onStateChange wiring.
    await act(async () => {
      mockBle.stateCallbacks.forEach((callback) => callback("poweredOn"));
    });
    expect(continueButton()["loading"]).toBe(false);

    // Attempt A: fill the real form, press Continue, retain A's callbacks.
    await fillForm("Alpha One", "PasswordA1!", ["cosmos"]);
    await pressContinue();
    const attemptA = readGranterCallbacks(tree);

    // Close attempt A through the production modal close guard.
    await act(async () => {
      attemptA.close();
    });
    expect(granterHosts(tree)).toHaveLength(0);

    // Attempt B starts fresh with different inputs and is left waiting.
    await fillForm("Beta Two", "PasswordB1!", ["osmosis", "cosmos"]);
    await pressContinue();
    const attemptB = readGranterCallbacks(tree);

    // Deliver A's stale selection while B is the current attempt.
    await act(async () => {
      await attemptA.select("stale-attempt-a-device");
    });

    // No BLE work, no vault creation, no navigation, no alert, no helper entry.
    expect(mockBle.open).not.toHaveBeenCalled();
    expect(mockLedgerInit).not.toHaveBeenCalled();
    expect(device.getPublicKey).not.toHaveBeenCalled();
    expect(mockRegisterConfig.createLedger).not.toHaveBeenCalled();
    expect(mockNavigation.reset).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    // B remains open and active with its own callbacks still mounted.
    const stillOpen = readGranterCallbacks(tree);
    expect(stillOpen.select).toBe(attemptB.select);
    expect(stillOpen.close).toBe(attemptB.close);
    expect(continueButton()["loading"]).toBe(true);

    // A stale close from the dismissed modal also cannot tear B down.
    await act(async () => {
      attemptA.close();
    });
    expect(granterHosts(tree)).toHaveLength(1);

    // B's own selection now completes with B's inputs, exactly once.
    await act(async () => {
      await attemptB.select("device-beta");
    });

    expect(mockBle.open).toHaveBeenCalledTimes(1);
    expect(mockBle.open).toHaveBeenCalledWith("device-beta");
    expect(device.getPublicKey).toHaveBeenCalledWith("Cosmos", {
      account: 0,
      change: 0,
      addressIndex: 0,
    });
    expect(mockRegisterConfig.createLedger).toHaveBeenCalledTimes(1);
    expect(mockRegisterConfig.createLedger).toHaveBeenCalledWith(
      pubKey,
      "Beta Two",
      "PasswordB1!",
      { account: 0, change: 0, addressIndex: 0 },
      "Cosmos",
      ["osmosis", "cosmos"]
    );
    expect(mockSetLastUsedLedgerDeviceId).toHaveBeenCalledWith("device-beta");
    expect(mockNavigation.reset).toHaveBeenCalledTimes(1);
    expect(mockNavigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [
        {
          name: "Register.End",
          params: { password: "PasswordB1!" },
        },
      ],
    });
    expect(mockStores.analyticsStore.setUserProperties).toHaveBeenCalledWith({
      registerType: "ledger",
      accountType: "ledger",
    });
    expect(device.close).toHaveBeenCalledTimes(1);

    // The screen cleaned its own modal/creating state after the commit.
    expect(granterHosts(tree)).toHaveLength(0);
    expect(continueButton()["loading"]).toBe(false);

    // Unmount runs the screen's attempt-invalidating cleanup effect and the
    // BLE subscription teardown; no callback can revive the attempt.
    await act(async () => {
      tree.unmount();
    });
    expect(mockBle.removeSubscription).toHaveBeenCalledTimes(1);
    await act(async () => {
      await attemptB.select("device-beta");
    });
    expect(mockRegisterConfig.createLedger).toHaveBeenCalledTimes(1);
    expect(mockBle.open).toHaveBeenCalledTimes(1);
    expect(mockNavigation.reset).toHaveBeenCalledTimes(1);
  });
});
