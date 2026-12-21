import { CARDANO_SERVICES_URLS } from "../config/config";
import type { CardanoNetwork } from "../utils/network";

export interface BlockfrostConfig {
  baseUrl: string;
  projectId: string;
}

export interface CardanoServicesConfig {
  baseUrl: string;
}

export interface NetworkConfigs {
  mainnet: BlockfrostConfig;
  preview: BlockfrostConfig;
  preprod: BlockfrostConfig;
  sanchonet: BlockfrostConfig;
}

export interface CardanoServicesConfigs {
  mainnet: CardanoServicesConfig;
  preview: CardanoServicesConfig;
  preprod: CardanoServicesConfig;
  sanchonet: CardanoServicesConfig;
}

export function getBlockfrostConfigs(): NetworkConfigs {
  return {
    mainnet: {
      baseUrl:
        process.env["BLOCKFROST_URL_MAINNET"] ||
        "https://cardano-mainnet.blockfrost.io/api/v0",
      projectId:
        process.env["BLOCKFROST_PROJECT_ID_MAINNET"] ||
        process.env["BLOCKFROST_API_KEY"] ||
        "",
    },
    preview: {
      baseUrl:
        process.env["BLOCKFROST_URL_PREVIEW"] ||
        "https://cardano-preview.blockfrost.io/api/v0",
      projectId:
        process.env["BLOCKFROST_PROJECT_ID_PREVIEW"] ||
        process.env["BLOCKFROST_API_KEY"] ||
        "",
    },
    preprod: {
      baseUrl:
        process.env["BLOCKFROST_URL_PREPROD"] ||
        "https://cardano-preprod.blockfrost.io/api/v0",
      projectId:
        process.env["BLOCKFROST_PROJECT_ID_PREPROD"] ||
        process.env["BLOCKFROST_API_KEY"] ||
        "",
    },
    sanchonet: {
      baseUrl:
        process.env["BLOCKFROST_URL_SANCHONET"] ||
        "https://cardano-sanchonet.blockfrost.io/api/v0",
      projectId:
        process.env["BLOCKFROST_PROJECT_ID_SANCHONET"] ||
        process.env["BLOCKFROST_API_KEY"] ||
        "",
    },
  };
}

export function getCardanoServicesConfigs(): CardanoServicesConfigs {
  return {
    mainnet: {
      baseUrl:
        process.env["CARDANO_SERVICES_URL_MAINNET"] ||
        CARDANO_SERVICES_URLS.mainnet,
    },
    preview: {
      baseUrl:
        process.env["CARDANO_SERVICES_URL_PREVIEW"] ||
        CARDANO_SERVICES_URLS.preview,
    },
    preprod: {
      baseUrl:
        process.env["CARDANO_SERVICES_URL_PREPROD"] ||
        CARDANO_SERVICES_URLS.preprod,
    },
    sanchonet: {
      baseUrl:
        process.env["CARDANO_SERVICES_URL_SANCHONET"] ||
        CARDANO_SERVICES_URLS.sanchonet,
    },
  };
}

export function getApiKeyForNetwork(network: CardanoNetwork): string | null {
  const configs = getBlockfrostConfigs();

  const config = configs[network];
  return config?.projectId || null;
}

export function isValidApiKey(key: string | null | undefined): boolean {
  const trimmed = key?.trim();
  return !!(trimmed && trimmed !== "<API_KEY>" && trimmed !== "undefined");
}

export function getNetworkConfig(
  network: CardanoNetwork
): BlockfrostConfig | null {
  const configs = getBlockfrostConfigs();

  const config = configs[network];
  const trimmedProjectId = config?.projectId?.trim();

  if (!config || !isValidApiKey(trimmedProjectId)) {
    return null;
  }

  return {
    ...config,
    projectId: trimmedProjectId!,
  };
}

export function getCardanoServicesConfig(
  network: CardanoNetwork
): CardanoServicesConfig | null {
  const configs = getCardanoServicesConfigs();

  return configs[network] ?? null;
}

export function logBlockfrostProviderStatus(
  network: CardanoNetwork,
  options: {
    providerReady: boolean;
    usesCustomResolver?: boolean;
  }
): void {
  if (options.providerReady) {
    return;
  }

  if (options.usesCustomResolver) {
    console.warn(
      `Blockfrost provider unavailable for ${network} network - limited functionality`
    );
    return;
  }

  const config = getNetworkConfig(network);
  if (!config || !isValidApiKey(config.projectId)) {
    console.warn(
      `Blockfrost API key not found for ${network} network - limited functionality`
    );
  }
}

/** Legacy built-in-only logging; kept for package API compatibility. */
export function logApiKeyStatus(network: CardanoNetwork): void {
  const config = getNetworkConfig(network);

  logBlockfrostProviderStatus(network, {
    providerReady: !!config && isValidApiKey(config.projectId),
    usesCustomResolver: false,
  });
}

export function isCardanoStakingEnabled(): boolean {
  return process.env["CARDANO_STAKING_ENABLED"] === "true";
}

/** Redact the known project ID before any SDK logger receives provider diagnostics. */
export function createSafeBlockfrostLogger(
  logger: import("ts-log").Logger,
  projectId: string
): import("ts-log").Logger {
  const safe = (value: unknown, seen = new Set<object>()): unknown => {
    if (typeof value === "string")
      return projectId ? value.split(projectId).join("[redacted]") : value;
    if (!value || typeof value !== "object") return value;
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    if (value instanceof Error)
      return {
        name: safe(value.name, seen),
        message: safe(value.message, seen),
        status:
          typeof (value as Error & { status?: unknown }).status === "number"
            ? (value as Error & { status: number }).status
            : undefined,
      };
    if (Array.isArray(value)) return value.map((item) => safe(item, seen));
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /project.?id|headers|request|url|config|cause|innerError/i.test(key)
          ? "[redacted]"
          : safe(item, seen),
      ])
    );
  };
  return Object.fromEntries(
    ["trace", "debug", "info", "warn", "error", "fatal"].map((level) => [
      level,
      (...args: unknown[]) => {
        const method = logger[level as keyof import("ts-log").Logger];
        if (typeof method === "function")
          method.apply(
            logger,
            args.map((item) => safe(item))
          );
      },
    ])
  ) as unknown as import("ts-log").Logger;
}
