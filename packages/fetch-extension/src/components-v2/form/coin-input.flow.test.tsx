import React from "react";
import { act, Simulate } from "react-dom/test-utils";
import { createRoot, Root } from "react-dom/client";
import { CoinInput, TokenSelectorDropdown } from "./coin-input";
import { AddressInput } from "./address-input";
import { StakeInput } from "./stake-input";
import { FeeButtonsInner } from "./fee-buttons-v2/fee-buttons";
import { CHAIN_ID_FETCHHUB } from "../../config.ui.var";
import { CoinPretty } from "@keplr-wallet/unit";
import { EmbedChainInfos } from "../../config";

const mockResolveFNS = jest.fn();
jest.mock("../../name-service/fns-apis", () => ({
  getBeneficiaryAddress: (...args: unknown[]) => mockResolveFNS(...args),
}));
jest.mock("../../pages-new/contact-book", () => ({
  ContactBookPage: () => null,
}));
jest.mock("../../pages-new/contact-book/your-wallets", () => ({
  YourWallets: () => null,
}));
jest.mock("../tabs/tabsPanel-2", () => ({ TabsPanel: () => null }));
jest.mock("./gas-form", () => ({ GasContainer: () => null }));
jest.mock("./gas-form/manual", () => ({ ManualFeeInput: () => null }));
jest.mock("./fee-buttons-v2/fee-currency-selector", () => ({
  FeeCurrencySelector: () => null,
}));

jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));

jest.mock("@keplr-wallet/hooks", () => {
  class EmptyAmountError extends Error {}
  class InvalidNumberAmountError extends Error {}
  class ZeroAmountError extends Error {}
  class NegativeAmountError extends Error {}
  class InsufficientAmountError extends Error {}
  class BridgeAmountError extends Error {}

  return {
    EmptyAmountError,
    InvalidNumberAmountError,
    ZeroAmountError,
    NegativeAmountError,
    InsufficientAmountError,
    BridgeAmountError,
  };
});

jest.mock("react-intl", () => ({
  useIntl: () => ({ formatMessage: ({ id }: { id: string }) => id }),
}));

jest.mock("../card", () => ({
  Card: (props: {
    heading?: React.ReactNode;
    subheading?: React.ReactNode;
    rightContent?: React.ReactNode;
    onClick?: (event: React.MouseEvent) => void;
  }) => (
    <div data-testid="card" onClick={(event) => props.onClick?.(event)}>
      <div>{props.heading}</div>
      <div>{props.subheading}</div>
      <div data-testid="card-right-content">{props.rightContent}</div>
    </div>
  ),
}));

jest.mock("../dropdown", () => ({
  Dropdown: (props: { isOpen: boolean; children: React.ReactNode }) =>
    props.isOpen ? <div data-testid="dropdown">{props.children}</div> : null,
}));

const mockStore = {
  priceStore: {
    supportedVsCurrencies: {
      usd: { currency: "usd" },
    },
    calculatePrice: jest.fn(() => ({
      shrink: () => ({
        maxDecimals: () => ({
          toString: () => "0.000999999",
        }),
      }),
    })),
    getPrice: jest.fn(() => 1),
  },
  queriesStore: {
    get: jest.fn(() => ({
      queryBalances: {
        getQueryBech32Address: () => ({
          balances: [
            {
              currency: {
                coinDenom: "ATOM",
                coinDecimals: 18,
                coinMinimalDenom: "uatom",
              },
              balance: {
                toDec: () => ({ toString: () => "0.000999999" }),
              },
            },
          ],
          getBalanceFromCurrency: () => ({
            toDec: () => ({
              isZero: () => false,
            }),
          }),
        }),
      },
    })),
  },
  accountStore: {
    getAccount: () => ({
      bech32Address: "cosmos1sender",
    }),
  },
  chainStore: {
    getChain: jest.fn((_chainId: string): any => ({
      chainId: "cardano-testnet",
      features: ["cardano"],
    })),
    current: {
      chainId: "cardano-testnet",
      features: ["cardano"],
    },
  },
  analyticsStore: {
    logEvent: jest.fn(),
  },
};

jest.mock("../../stores", () => ({
  useStore: () => mockStore,
}));

jest.mock("../../languages", () => ({
  useLanguage: () => ({ fiatCurrency: "usd" }),
}));

const mockDefaultQueries = mockStore.queriesStore.get.getMockImplementation()!;
const mockDefaultChain = mockStore.chainStore.current;

describe("CoinInput display formatting behavior", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalCrypto = globalThis.crypto;

  beforeEach(() => {
    mockStore.priceStore.getPrice.mockReturnValue(1);
    mockStore.queriesStore.get.mockImplementation(mockDefaultQueries);
    mockStore.chainStore.current = mockDefaultChain;
    Object.defineProperty(globalThis, "crypto", {
      value: {
        getRandomValues: (arr: Uint8Array) => arr.fill(1),
      },
      configurable: true,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.removeChild(container);
    Object.defineProperty(globalThis, "crypto", {
      value: originalCrypto,
      configurable: true,
    });
    jest.clearAllMocks();
  });

  const renderCoinInput = (amountConfig: any) => {
    act(() => {
      root.render(
        <CoinInput
          amountConfig={amountConfig}
          showAllBalance={false}
          disableAllBalance={false}
        />
      );
    });
  };

  it("keeps token input raw while focused and formatted on blur", async () => {
    const amountConfig = {
      amount: "0.000999999",
      error: undefined,
      setAmount: jest.fn(),
      toggleIsMax: jest.fn(),
      sendCurrency: {
        coinDenom: "ATOM",
        coinDecimals: 18,
        coinMinimalDenom: "uatom",
      },
    };

    renderCoinInput(amountConfig);

    const input = container.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("0.001");

    await act(async () => {
      Simulate.focus(input);
    });
    expect(input.value).toBe("0.000999999");

    await act(async () => {
      Simulate.blur(input);
    });
    expect(input.value).toBe("0.001");
  });

  it("keeps fiat input raw while focused and formatted on blur", async () => {
    const amountConfig = {
      amount: "0.000999999",
      error: undefined,
      setAmount: jest.fn(),
      toggleIsMax: jest.fn(),
      sendCurrency: {
        coinDenom: "ATOM",
        coinDecimals: 18,
        coinMinimalDenom: "uatom",
        coinGeckoId: "cosmos",
      },
    };

    renderCoinInput(amountConfig);

    const toggleButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Change to")
    ) as HTMLButtonElement;

    await act(async () => {
      toggleButton.click();
    });

    const input = container.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("0.001");

    await act(async () => {
      Simulate.focus(input);
    });
    expect(input.value).toBe("0.000999999");

    await act(async () => {
      Simulate.blur(input);
    });
    expect(input.value).toBe("0.001");
  });

  it("use max keeps amount state ownership in amountConfig", async () => {
    const amountConfig = {
      amount: "1",
      error: undefined,
      setAmount: jest.fn(),
      toggleIsMax: jest.fn(),
      sendCurrency: {
        coinDenom: "ATOM",
        coinDecimals: 6,
        coinMinimalDenom: "uatom",
      },
    };

    renderCoinInput(amountConfig);

    const useMaxButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Use max")
    ) as HTMLButtonElement;
    expect(useMaxButton).toBeDefined();

    await act(async () => {
      useMaxButton.click();
    });

    expect(amountConfig.toggleIsMax).toHaveBeenCalledTimes(1);
    expect(amountConfig.setAmount).not.toHaveBeenCalled();
  });

  it("formats available and dropdown balances in token selector", async () => {
    const amountConfig = {
      chainId: "cardano-testnet",
      sender: "cosmos1sender",
      sendCurrency: {
        coinDenom: "ATOM",
        coinDecimals: 18,
        coinMinimalDenom: "uatom",
      },
      setSendCurrency: jest.fn(),
    };

    act(() => {
      root.render(<TokenSelectorDropdown amountConfig={amountConfig as any} />);
    });

    expect(container.textContent).toContain("Available: 0.001");
    expect(container.textContent).not.toContain("Available: 0.000999999");

    const selectorCard = container.querySelector(
      "[data-testid='card']"
    ) as HTMLElement;
    await act(async () => {
      selectorCard.click();
    });

    const rightContents = [
      ...container.querySelectorAll("[data-testid='card-right-content']"),
    ].map((el) => el.textContent ?? "");
    expect(rightContents.some((text) => text.includes("0.001"))).toBe(true);
    expect(rightContents.some((text) => text.includes("0.000999999"))).toBe(
      false
    );
  });

  it("keeps raw typing synchronous and rejects stale resolver results; blur and warning remain nonblocking", async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    mockResolveFNS
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );
    const config: any = {
      chainId: CHAIN_ID_FETCHHUB,
      rawRecipient: "",
      error: undefined,
    };
    config.setRawRecipient = jest.fn((value: string) => {
      config.rawRecipient = value;
    });
    const blur = jest.fn();
    const render = () =>
      act(() =>
        root.render(
          <AddressInput
            recipientConfig={config}
            value=""
            disableAddressBook
            onRecipientBlur={blur}
            warningText="Check this recipient"
          />
        )
      );
    render();
    const input = container.querySelector("input")!;
    await act(async () => {
      Simulate.change(input, { target: { value: "first.fet" } } as any);
    });
    expect(config.rawRecipient).toBe("first.fet");
    expect(mockResolveFNS).toHaveBeenLastCalledWith(
      CHAIN_ID_FETCHHUB,
      "first.fet"
    );
    await act(async () => {
      Simulate.change(input, { target: { value: "second.fet" } } as any);
    });
    expect(config.rawRecipient).toBe("second.fet");
    await act(async () => {
      resolveFirst({ address: "fetch1stale" });
    });
    expect(config.rawRecipient).toBe("second.fet");
    expect(container.textContent).toContain("Fetching owner address");
    await act(async () => {
      resolveSecond({ address: "fetch1current" });
    });
    expect(config.rawRecipient).toBe("fetch1current");
    expect(container.textContent).not.toContain("Fetching owner address");
    render();
    await act(async () => {
      Simulate.blur(input);
    });
    expect(blur).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Check this recipient");
    expect(input.disabled).toBe(false);
  });

  it("preserves typed fiat through amount rerenders and converts through the current price", async () => {
    const config: any = {
      amount: "1",
      error: undefined,
      sendCurrency: {
        coinDenom: "ATOM",
        coinMinimalDenom: "uatom",
        coinDecimals: 6,
        coinGeckoId: "cosmos",
      },
    };
    config.setAmount = jest.fn((amount: string) => {
      config.amount = amount;
    });
    const render = (fiat: boolean) =>
      act(() =>
        root.render(
          <StakeInput
            label="Amount"
            amountConfig={config}
            availableBalance="10"
            isToggleClicked={fiat}
          />
        )
      );
    render(false);
    render(true);
    const input = container.querySelector("input")!;
    await act(async () => {
      Simulate.change(input, { target: { value: "1.2300" } } as any);
    });
    expect(config.setAmount).toHaveBeenLastCalledWith("1.230000");
    render(true);
    expect(input.value).toBe("1.2300");
    expect(mockStore.priceStore.getPrice).toHaveBeenLastCalledWith(
      "cosmos",
      "usd"
    );
    await act(async () => {
      Simulate.change(input, { target: { value: "" } } as any);
    });
    expect(config.setAmount).toHaveBeenLastCalledWith("");
    render(true);
    expect(input.value).toBe("");
    config.amount = "2";
    render(false);
    expect(input.value).toBe("2");
  });

  it("uses request chain and exact nonzero Cardano numeric fee with separate multiword denom", async () => {
    const currency = {
      coinDenom: "ADA native",
      coinMinimalDenom: "lovelace",
      coinDecimals: 6,
    };
    const fee = new CoinPretty(currency, "170957");
    const metric = jest.spyOn(CoinPretty.prototype, "toMetricPrefix");
    const config: any = {
      chainId: "request-cardano",
      feeCurrency: currency,
      fee,
      feeType: "average",
      isManual: false,
      getFeeTypePretty: () => fee,
      setFeeType: jest.fn(),
    };
    act(() =>
      root.render(
        <FeeButtonsInner
          feeConfig={config}
          gasConfig={{ gasRaw: "999999" } as any}
          priceStore={{ calculatePrice: () => undefined } as any}
          feeButtonState={{ isGasInputOpen: false } as any}
        />
      )
    );
    expect(mockStore.chainStore.getChain).toHaveBeenLastCalledWith(
      "request-cardano"
    );
    expect(container.textContent).toContain("0.170957 ADA native");
    expect(container.textContent).not.toContain("999999");
    expect(metric).not.toHaveBeenCalled();
    await act(async () => {
      Simulate.click(container.querySelector('img[alt="settings"]')!);
    });
    const right = [
      ...container.querySelectorAll('[data-testid="card-right-content"]'),
    ];
    expect(
      right.some(
        (el) =>
          el.children[0]?.children[0]?.textContent === "0.170957" &&
          el.children[0]?.children[1]?.textContent === "ADA native"
      )
    ).toBe(true);
    metric.mockRestore();
  });

  it("actual Ethereum metadata exposes nonzero native and ERC20 balances without Cosmos queries", async () => {
    const ethereum: any = EmbedChainInfos.find(
      (chain: any) => chain.chainId === "eip155:1"
    );
    expect(ethereum.features).not.toContain("evm");
    expect(ethereum.features).toEqual(
      expect.arrayContaining(["eth-key-sign", "eth-address-gen"])
    );
    expect(ethereum.evm.chainId).toBe(1);
    mockStore.chainStore.current = ethereum;
    const eth = ethereum.currencies.find(
      (c: any) => c.coinMinimalDenom === "eth"
    );
    const erc20 = ethereum.currencies.find((c: any) =>
      c.coinMinimalDenom.startsWith("erc20:")
    );
    const balances = [
      { currency: eth, balance: new CoinPretty(eth, "1500000000000000000") },
      {
        currency: erc20,
        balance: new CoinPretty(erc20, "2000000000000000000"),
      },
    ];
    const cosmosAccess = jest.fn(() => {
      throw new Error("Pure Ethereum cannot read Cosmos spendable balances");
    });
    const queries: any = {
      queryBalances: {
        getQueryBech32Address: () => ({
          balances,
          getBalanceFromCurrency: (currency: any) =>
            balances.find(
              (b) => b.currency.coinMinimalDenom === currency.coinMinimalDenom
            )!.balance,
        }),
      },
    };
    Object.defineProperty(queries, "cosmos", { get: cosmosAccess });
    mockStore.queriesStore.get.mockReturnValue(queries);
    const amount: any = {
      chainId: ethereum.chainId,
      sender: "0x1111111111111111111111111111111111111111",
      sendCurrency: eth,
      setSendCurrency: jest.fn(),
    };
    act(() => root.render(<TokenSelectorDropdown amountConfig={amount} />));
    expect(container.textContent).toContain("Available: 1.5");
    await act(async () => {
      (container.querySelector('[data-testid="card"]') as HTMLElement).click();
    });
    const cards = [...container.querySelectorAll('[data-testid="card"]')];
    expect(
      cards.some(
        (c) =>
          c.textContent?.includes(erc20.coinDenom) &&
          c.querySelector('[data-testid="card-right-content"]')?.textContent ===
            "2"
      )
    ).toBe(true);
    const asset = cards.find((c) =>
      c.textContent?.includes(erc20.coinDenom)
    ) as HTMLElement;
    await act(async () => asset.click());
    expect(amount.setSendCurrency).toHaveBeenCalledWith(erc20);
    expect(cosmosAccess).not.toHaveBeenCalled();
  });

  describe.each(["coin", "stake"] as const)("%s", (control) => {
    it.each([
      ["missing", undefined],
      ["loading", undefined],
      ["invalid", NaN],
      ["infinite", Infinity],
      ["zero", 0],
      ["negative", -1],
      ["non-number", "invalid"],
    ])(
      "invalidates prior spend amount on %s quote and recovers only from a fresh positively priced edit",
      async (_state, quote) => {
        const config: any = {
          amount: "1",
          error: undefined,
          toggleIsMax: jest.fn(),
          sendCurrency: {
            coinDenom: "ATOM",
            coinMinimalDenom: "uatom",
            coinDecimals: 6,
            coinGeckoId: "cosmos",
          },
        };
        config.setAmount = jest.fn((value: string) => {
          config.amount = value;
        });
        const renderStake = (fiat: boolean) =>
          act(() =>
            root.render(
              <StakeInput
                label="Amount"
                amountConfig={config}
                availableBalance="10"
                isToggleClicked={fiat}
              />
            )
          );
        if (control === "coin") {
          renderCoinInput(config);
          const toggle = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Change to")
          )!;
          await act(async () => toggle.click());
        } else {
          renderStake(false);
          renderStake(true);
        }
        mockStore.priceStore.getPrice.mockReturnValue(quote as any);
        const input = container.querySelector("input")!;
        await act(async () => {
          Simulate.change(input, { target: { value: "500" } } as any);
        });
        expect(input.value).toBe("500");
        expect(config.amount).toBe("");
        expect(config.setAmount).toHaveBeenLastCalledWith("");
        if (control === "coin") renderCoinInput(config);
        else renderStake(true);
        expect(input.value).toBe("500");
        mockStore.priceStore.getPrice.mockReturnValue(2);
        await act(async () => {
          Simulate.change(input, { target: { value: "502" } } as any);
        });
        expect(input.value).toBe("502");
        expect(config.amount).toBe("251.000000");
      }
    );
  });
});
