import {
  CommunityChainInfoRepo,
  EmbedChainInfos,
  EthereumEndpoint,
} from "../config";
import {
  QueriesStore,
  CoinGeckoPriceStore,
  AccountStore,
  CosmosQueries,
  CosmwasmQueries,
  SecretQueries,
  CosmosAccount,
  CosmwasmAccount,
  SecretAccount,
  ObservableQuery,
  DeferInitialQueryController,
  ActivityStore,
  ProposalStore,
  TokenGraphStore,
} from "@keplr-wallet/stores";
import {
  KeyRingStore,
  InteractionStore,
  SignInteractionStore,
  TokensStore,
  LedgerInitStore,
  PermissionStore,
  PermissionManagerStore,
  ChainSuggestStore,
} from "@keplr-wallet/stores-core";
import { IBCCurrencyRegistrarInner } from "@keplr-wallet/stores-ibc";
import { AsyncKVStore } from "../common";
import { APP_PORT } from "@keplr-wallet/router";
import { RNEnv, RNRouterUI, RNMessageRequesterInternal } from "../router";
import { ChainStore } from "./chain";
import EventEmitter from "eventemitter3";
import { reaction } from "mobx";
import { Keplr } from "@keplr-wallet/provider";
import { KeychainStore } from "./keychain";
import { WalletConnectStore } from "./wallet-connect";
import { FeeType } from "@keplr-wallet/hooks";
import { AmplitudeApiKey } from "../config";
import { AnalyticsStore, NoopAnalyticsClient } from "@keplr-wallet/analytics";
import { Amplitude } from "@amplitude/react-native";
import { ChainIdHelper } from "@keplr-wallet/cosmos";
import {
  AxelarEVMBridgeCurrencyRegistrar,
  GravityBridgeCurrencyRegistrar,
  KeplrETCQueries,
} from "@keplr-wallet/stores-etc";

export class RootStore {
  public readonly chainStore: ChainStore;
  public readonly keyRingStore: KeyRingStore;

  public readonly interactionStore: InteractionStore;
  public readonly permissionStore: PermissionStore;
  public readonly generalPermissionStore: PermissionManagerStore;
  public readonly ledgerInitStore: LedgerInitStore;
  public readonly signInteractionStore: SignInteractionStore;
  public readonly chainSuggestStore: ChainSuggestStore;
  public readonly proposalStore: ProposalStore;
  public readonly activityStore: ActivityStore;
  public readonly tokenGraphStore: TokenGraphStore;
  public readonly accountBaseStore: AsyncKVStore;

  public readonly queriesStore: QueriesStore<
    [CosmosQueries, CosmwasmQueries, SecretQueries, KeplrETCQueries]
  >;
  public readonly accountStore: AccountStore<
    [CosmosAccount, CosmwasmAccount, SecretAccount]
  >;
  public readonly priceStore: CoinGeckoPriceStore;
  public readonly tokensStore: TokensStore;

  protected readonly ibcCurrencyRegistrar: IBCCurrencyRegistrarInner;
  protected readonly gravityBridgeCurrencyRegistrar: GravityBridgeCurrencyRegistrar;
  protected readonly axelarEVMBridgeCurrencyRegistrar: AxelarEVMBridgeCurrencyRegistrar;

  public readonly keychainStore: KeychainStore;
  public readonly walletConnectStore: WalletConnectStore;

  public readonly analyticsStore: AnalyticsStore<
    {
      chainId?: string;
      chainIds?: string[];
      chainIdentifier?: string;
      chainIdentifiers?: string[];
      chainName?: string;
      toChainId?: string;
      toChainName?: string;
      registerType?: "seed" | "google" | "apple" | "ledger" | "keystone" | "qr";
      feeType?: FeeType | undefined;
      rpc?: string;
      rest?: string;
      pageName?: string;
      tabName?: string;
      isClaimAll?: boolean;
      selectedPrivacySetting?: string;
      readReceipt?: boolean;
      message?: string;
      action?: string;
      accountType?: string;
      validatorName?: string;
      toValidatorName?: string;
    },
    {
      registerType?: "seed" | "google" | "apple" | "ledger" | "keystone" | "qr";
      accountType?: "mnemonic" | "privateKey" | "ledger" | "keystone";
      currency?: string;
      language?: string;
      totalAccounts?: number;
    }
  >;
  constructor() {
    const router = new RNRouterUI(RNEnv.produceEnv);

    const eventEmitter = new EventEmitter();
    this.proposalStore = new ProposalStore();

    // Order is important.
    this.interactionStore = new InteractionStore(
      router,
      new RNMessageRequesterInternal()
    );
    this.generalPermissionStore = new PermissionManagerStore(
      new RNMessageRequesterInternal()
    );
    this.permissionStore = new PermissionStore(
      this.interactionStore,
      this.generalPermissionStore,
      new RNMessageRequesterInternal()
    );
    this.ledgerInitStore = new LedgerInitStore(
      this.interactionStore,
      new RNMessageRequesterInternal()
    );
    this.signInteractionStore = new SignInteractionStore(this.interactionStore);
    this.chainSuggestStore = new ChainSuggestStore(
      this.interactionStore,
      CommunityChainInfoRepo
    );

    ObservableQuery.experimentalDeferInitialQueryController =
      new DeferInitialQueryController();

    this.keyRingStore = new KeyRingStore(
      {
        dispatchEvent: (type: string) => {
          eventEmitter.emit(type);
        },
      },
      new RNMessageRequesterInternal()
    );

    this.chainStore = new ChainStore(
      new AsyncKVStore("store_chain_config"),
      EmbedChainInfos,
      new RNMessageRequesterInternal(),
      ObservableQuery.experimentalDeferInitialQueryController,
      () => this.keyRingStore.selectedKeyInfo?.id
    );

    this.queriesStore = new QueriesStore(
      // Fix prefix key because there was a problem with storage being corrupted.
      // In the case of storage where the prefix key is "store_queries" or "store_queries_fix", "store_queries_fix2",
      // we should not use it because it is already corrupted in some users.
      // https://github.com/chainapsis/keplr-wallet/issues/275
      // https://github.com/chainapsis/keplr-wallet/issues/278
      // https://github.com/chainapsis/keplr-wallet/issues/318
      new AsyncKVStore("store_queries_fix3"),
      this.chainStore,
      {
        responseDebounceMs: 75,
      },
      CosmosQueries.use(),
      CosmwasmQueries.use(),
      SecretQueries.use({
        apiGetter: async () => {
          return new Keplr("0.13.11", "core", new RNMessageRequesterInternal());
        },
      }),
      KeplrETCQueries.use({
        ethereumURL: EthereumEndpoint,
        skipTokenInfoBaseURL: "",
        skipTokenInfoAPIURI: "",
        txCodecBaseURL: "",
        topupBaseURL: "",
      })
    );

    this.activityStore = new ActivityStore(
      new AsyncKVStore("store_activity_config"),
      this.chainStore
    );

    this.tokenGraphStore = new TokenGraphStore(
      new AsyncKVStore("store_token_graph_config"),
      this.chainStore
    );
    this.accountBaseStore = new AsyncKVStore("store_account_config");

    this.accountStore = new AccountStore(
      {
        addEventListener: (type: string, fn: () => void) => {
          eventEmitter.addListener(type, fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          eventEmitter.removeListener(type, fn);
        },
      },
      this.chainStore,
      this.activityStore,
      this.tokenGraphStore,
      this.accountBaseStore,
      async () => {
        return new Keplr("0.13.11", "core", new RNMessageRequesterInternal());
      },
      () => {
        return {
          suggestChain: false,
          autoInit: true,
          getKeplr: async () => {
            return new Keplr(
              "0.13.11",
              "core",
              new RNMessageRequesterInternal()
            );
          },
        };
      },
      CosmosAccount.use({
        queriesStore: this.queriesStore,
        msgOptsCreator: (chainId) => {
          if (chainId.startsWith("osmosis")) {
            return {
              send: {
                native: {
                  gas: 100000,
                },
              },
              undelegate: {
                gas: 350000,
              },
              redelegate: {
                gas: 550000,
              },
              withdrawRewards: {
                gas: 300000,
              },
            };
          }

          if (chainId.startsWith("stargaze-")) {
            return {
              send: {
                native: {
                  gas: 100000,
                },
              },
              withdrawRewards: {
                gas: 200000,
              },
            };
          }
        },
      }),
      CosmwasmAccount.use({
        queriesStore: this.queriesStore,
      }),
      SecretAccount.use({
        queriesStore: this.queriesStore,
      })
    );

    this.priceStore = new CoinGeckoPriceStore(
      new AsyncKVStore("store_prices"),
      {
        usd: {
          currency: "usd",
          symbol: "$",
          symbolName: "$",
          maxDecimals: 2,
          locale: "en-US",
          name: "United States Dollar",
        },
        aed: {
          currency: "aed",
          symbol: "د.إ",
          symbolName: "AED",
          maxDecimals: 2,
          locale: "ar-AE",
          name: "United Arab Emirates Dirham",
        },
        ars: {
          currency: "ars",
          symbol: "$",
          symbolName: "ARS",
          maxDecimals: 2,
          locale: "es-AR",
          name: "Argentine Peso",
        },
        aud: {
          currency: "aud",
          symbol: "AU$",
          symbolName: "AU$",
          maxDecimals: 2,
          locale: "en-AU",
          name: "Australian Dollar",
        },
        bdt: {
          currency: "bdt",
          symbol: "৳",
          symbolName: "BDT",
          maxDecimals: 2,
          locale: "bn-BD",
          name: "Bangladeshi Taka",
        },
        bhd: {
          currency: "bhd",
          symbol: ".د.ب",
          symbolName: "BHD",
          maxDecimals: 3,
          locale: "ar-BH",
          name: "Bahraini Dinar",
        },
        bmd: {
          currency: "bmd",
          symbol: "BD$",
          symbolName: "BD$",
          maxDecimals: 2,
          locale: "en-BM",
          name: "Bermudian Dollar",
        },
        brl: {
          currency: "brl",
          symbol: "R$",
          symbolName: "R$",
          maxDecimals: 2,
          locale: "pt-BR",
          name: "Brazilian Real",
        },
        cad: {
          currency: "cad",
          symbol: "CA$",
          symbolName: "CA$",
          maxDecimals: 2,
          locale: "en-CA",
          name: "Canadian Dollar",
        },
        chf: {
          currency: "chf",
          symbol: "CHF",
          symbolName: "CHF",
          maxDecimals: 2,
          locale: "de-CH",
          name: "Swiss Franc",
        },
        clp: {
          currency: "clp",
          symbol: "$",
          symbolName: "CLP",
          maxDecimals: 2,
          locale: "es-CL",
          name: "Chilean Peso",
        },
        cny: {
          currency: "cny",
          symbol: "¥",
          symbolName: "CN¥",
          maxDecimals: 1,
          locale: "zh-CN",
          name: "Chinese Yuan",
        },
        czk: {
          currency: "czk",
          symbol: "Kč",
          symbolName: "CZK",
          maxDecimals: 2,
          locale: "cs-CZ",
          name: "Czech Koruna",
        },
        dkk: {
          currency: "dkk",
          symbol: "kr",
          symbolName: "DKK",
          maxDecimals: 2,
          locale: "da-DK",
          name: "Danish Krone",
        },
        eur: {
          currency: "eur",
          symbol: "€",
          symbolName: "€",
          maxDecimals: 2,
          locale: "en-IE",
          name: "Euro",
        },
        gbp: {
          currency: "gbp",
          symbol: "£",
          symbolName: "£",
          maxDecimals: 2,
          locale: "en-GB",
          name: "British Pound Sterling",
        },
        gel: {
          currency: "gel",
          symbol: "₾",
          symbolName: "GEL",
          maxDecimals: 2,
          locale: "ka-GE",
          name: "Georgian Lari",
        },
        hkd: {
          currency: "hkd",
          symbol: "HK$",
          symbolName: "HK$",
          maxDecimals: 1,
          locale: "en-HK",
          name: "Hong Kong Dollar",
        },
        huf: {
          currency: "huf",
          symbol: "Ft",
          symbolName: "HUF",
          maxDecimals: 2,
          locale: "hu-HU",
          name: "Hungarian Forint",
        },
        idr: {
          currency: "idr",
          symbol: "Rp",
          symbolName: "IDR",
          maxDecimals: 2,
          locale: "id-ID",
          name: "Indonesian Rupiah",
        },
        ils: {
          currency: "ils",
          symbol: "₪",
          symbolName: "₪",
          maxDecimals: 2,
          locale: "he-IL",
          name: "Israeli New Shekel",
        },
        inr: {
          currency: "inr",
          symbol: "₹",
          symbolName: "₹",
          maxDecimals: 1,
          locale: "en-IN",
          name: "Indian Rupee",
        },
        jpy: {
          currency: "jpy",
          symbol: "¥",
          symbolName: "¥",
          maxDecimals: 2,
          locale: "ja-JP",
          name: "Japanese Yen",
        },
        krw: {
          currency: "krw",
          symbol: "₩",
          symbolName: "₩",
          maxDecimals: 2,
          locale: "ko-KR",
          name: "South Korean Won",
        },
        kwd: {
          currency: "kwd",
          symbol: "د.ك",
          symbolName: "KWD",
          maxDecimals: 3,
          locale: "ar-KW",
          name: "Kuwaiti Dinar",
        },
        lkr: {
          currency: "lkr",
          symbol: "Rs",
          symbolName: "LKR",
          maxDecimals: 2,
          locale: "si-LK",
          name: "Sri Lankan Rupee",
        },
        mmk: {
          currency: "mmk",
          symbol: "K",
          symbolName: "MMK",
          maxDecimals: 0,
          locale: "my-MM",
          name: "Myanmar Kyat",
        },
        mxn: {
          currency: "mxn",
          symbol: "MX$",
          symbolName: "MX$",
          maxDecimals: 2,
          locale: "es-MX",
          name: "Mexican Peso",
        },
        myr: {
          currency: "myr",
          symbol: "RM",
          symbolName: "RM",
          maxDecimals: 2,
          locale: "ms-MY",
          name: "Malaysian Ringgit",
        },
        ngn: {
          currency: "ngn",
          symbol: "₦",
          symbolName: "NGN",
          maxDecimals: 2,
          locale: "en-NG",
          name: "Nigerian Naira",
        },
        nok: {
          currency: "nok",
          symbol: "kr",
          symbolName: "NOK",
          maxDecimals: 2,
          locale: "nb-NO",
          name: "Norwegian Krone",
        },
        nzd: {
          currency: "nzd",
          symbol: "NZ$",
          symbolName: "NZ$",
          maxDecimals: 2,
          locale: "en-NZ",
          name: "New Zealand Dollar",
        },
        php: {
          currency: "php",
          symbol: "₱",
          symbolName: "₱",
          maxDecimals: 2,
          locale: "en-PH",
          name: "Philippine Peso",
        },
        pkr: {
          currency: "pkr",
          symbol: "₨",
          symbolName: "PKR",
          maxDecimals: 2,
          locale: "en-PK",
          name: "Pakistani Rupee",
        },
        pln: {
          currency: "pln",
          symbol: "zł",
          symbolName: "PLN",
          maxDecimals: 2,
          locale: "pl-PL",
          name: "Polish Zloty",
        },
        rub: {
          currency: "rub",
          symbol: "₽",
          symbolName: "RUB",
          maxDecimals: 2,
          locale: "ru-RU",
          name: "Russian Ruble",
        },
        sar: {
          currency: "sar",
          symbol: "ر.س",
          symbolName: "SAR",
          maxDecimals: 2,
          locale: "ar-SA",
          name: "Saudi Riyal",
        },
        sek: {
          currency: "sek",
          symbol: "kr",
          symbolName: "SEK",
          maxDecimals: 2,
          locale: "sv-SE",
          name: "Swedish Krona",
        },
        sgd: {
          currency: "sgd",
          symbol: "S$",
          symbolName: "S$",
          maxDecimals: 2,
          locale: "en-SG",
          name: "Singapore Dollar",
        },
        thb: {
          currency: "thb",
          symbol: "฿",
          symbolName: "THB",
          maxDecimals: 2,
          locale: "th-TH",
          name: "Thai Baht",
        },
        try: {
          currency: "try",
          symbol: "₺",
          symbolName: "TRY",
          maxDecimals: 2,
          locale: "tr-TR",
          name: "Turkish Lira",
        },
        twd: {
          currency: "twd",
          symbol: "NT$",
          symbolName: "NT$",
          maxDecimals: 2,
          locale: "zh-TW",
          name: "New Taiwan Dollar",
        },
        uah: {
          currency: "uah",
          symbol: "₴",
          symbolName: "UAH",
          maxDecimals: 2,
          locale: "uk-UA",
          name: "Ukrainian Hryvnia",
        },
        vef: {
          currency: "vef",
          symbol: "Bs",
          symbolName: "VEF",
          maxDecimals: 2,
          locale: "es-VE",
          name: "Venezuelan Bolívar",
        },
        vnd: {
          currency: "vnd",
          symbol: "₫",
          symbolName: "VND",
          maxDecimals: 2,
          locale: "vi-VN",
          name: "Vietnamese Dong",
        },
        zar: {
          currency: "zar",
          symbol: "R",
          symbolName: "ZAR",
          maxDecimals: 2,
          locale: "en-ZA",
          name: "South African Rand",
        },
      },
      "usd"
    );

    // CoinGeckoPriceStore keeps the selected currency in memory only, so
    // persist it here and restore it on launch.
    const uiSettingsStore = new AsyncKVStore("store_ui_settings");
    uiSettingsStore
      .get<string>("default_vs_currency")
      .then((saved) => {
        if (saved && this.priceStore.supportedVsCurrencies[saved]) {
          this.priceStore.setDefaultVsCurrency(saved);
        }
      })
      .catch((e) => console.log("Failed to restore currency", e));
    this.stopCurrencySync = reaction(
      () => this.priceStore.defaultVsCurrency,
      (vsCurrency) => {
        uiSettingsStore
          .set("default_vs_currency", vsCurrency)
          .catch((e) => console.log("Failed to save currency", e));
      }
    );

    this.tokensStore = new TokensStore(
      {
        addEventListener: (type: string, fn: () => void) => {
          eventEmitter.addListener(type, fn);
        },
      },
      new RNMessageRequesterInternal(),
      this.chainStore,
      this.accountStore,
      this.keyRingStore,
      this.interactionStore
    );

    this.ibcCurrencyRegistrar = new IBCCurrencyRegistrarInner(
      new AsyncKVStore("store_test_ibc_currency_registrar"),
      24 * 3600 * 1000,
      60 * 60 * 1000,
      this.chainStore,
      this.accountStore,
      this.queriesStore
    );

    this.gravityBridgeCurrencyRegistrar = new GravityBridgeCurrencyRegistrar(
      new AsyncKVStore("store_gravity_bridge_currency_registrar"),
      24 * 3600 * 1000,
      this.chainStore,
      this.queriesStore
    );
    this.axelarEVMBridgeCurrencyRegistrar =
      new AxelarEVMBridgeCurrencyRegistrar(
        new AsyncKVStore("store_axelar_evm_bridge_currency_registrar"),
        24 * 3600 * 1000,
        this.chainStore,
        this.queriesStore,
        "ethereum"
      );

    router.listen(APP_PORT);

    this.keychainStore = new KeychainStore(
      new AsyncKVStore("store_keychain"),
      this.keyRingStore
    );

    this.walletConnectStore = new WalletConnectStore(
      new AsyncKVStore("store_wallet_connect"),
      {
        addEventListener: (type: string, fn: () => void) => {
          eventEmitter.addListener(type, fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          eventEmitter.removeListener(type, fn);
        },
      },
      this.chainStore,
      this.keyRingStore,
      this.permissionStore,
      this.generalPermissionStore
    );

    this.analyticsStore = new AnalyticsStore(
      (() => {
        if (!AmplitudeApiKey) {
          return new NoopAnalyticsClient();
        } else {
          const amplitudeClient = Amplitude.getInstance();
          amplitudeClient.init(AmplitudeApiKey);

          return amplitudeClient;
        }
      })(),
      {
        logEvent: (eventName, eventProperties) => {
          if (eventProperties?.chainId || eventProperties?.toChainId) {
            eventProperties = {
              ...eventProperties,
            };

            if (eventProperties.chainId) {
              eventProperties.chainId = ChainIdHelper.parse(
                eventProperties.chainId
              ).identifier;
            }

            if (eventProperties.toChainId) {
              eventProperties.toChainId = ChainIdHelper.parse(
                eventProperties.toChainId
              ).identifier;
            }
          }

          return {
            eventName,
            eventProperties,
          };
        },
      }
    );
  }

  private readonly stopCurrencySync: () => void;

  dispose(): void {
    this.stopCurrencySync();
    this.chainStore.dispose();
  }
}

export function createRootStore() {
  return new RootStore();
}
