import {
  createGateway,
  defaultSettingsMiddleware,
  wrapLanguageModel,
  type GatewayModelId,
  type JSONValue,
  type LanguageModel,
} from "ai";
import type { AnthropicLanguageModelOptions } from "@ai-sdk/anthropic";
import {
  createOpenAI,
  type OpenAIResponsesProviderOptions,
} from "@ai-sdk/openai";

function supportsAdaptiveAnthropicThinking(modelId: string): boolean {
  return modelId.includes("4.6") || modelId.includes("4.7");
}

// Models with adaptive thinking support use effort control.
// Older models use the legacy extended thinking API with a budget.
function getAnthropicSettings(modelId: string): AnthropicLanguageModelOptions {
  if (supportsAdaptiveAnthropicThinking(modelId)) {
    return {
      effort: "medium",
      thinking: { type: "adaptive" },
    } satisfies AnthropicLanguageModelOptions;
  }

  return {
    thinking: { type: "enabled", budgetTokens: 8000 },
  };
}

function isJsonObject(value: unknown): value is Record<string, JSONValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toProviderOptionsRecord(
  options: Record<string, unknown>,
): Record<string, JSONValue> {
  return options as Record<string, JSONValue>;
}

function mergeRecords(
  base: Record<string, JSONValue>,
  override: Record<string, JSONValue>,
): Record<string, JSONValue> {
  const merged: Record<string, JSONValue> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    const existingValue = merged[key];

    if (isJsonObject(existingValue) && isJsonObject(value)) {
      merged[key] = mergeRecords(existingValue, value);
      continue;
    }

    merged[key] = value;
  }

  return merged;
}

export type ProviderOptionsByProvider = Record<
  string,
  Record<string, JSONValue>
>;

export function mergeProviderOptions(
  defaults: ProviderOptionsByProvider,
  overrides?: ProviderOptionsByProvider,
): ProviderOptionsByProvider {
  if (!overrides || Object.keys(overrides).length === 0) {
    return defaults;
  }

  const merged: ProviderOptionsByProvider = { ...defaults };

  for (const [provider, providerOverrides] of Object.entries(overrides)) {
    const providerDefaults = merged[provider];

    if (!providerDefaults) {
      merged[provider] = providerOverrides;
      continue;
    }

    merged[provider] = mergeRecords(providerDefaults, providerOverrides);
  }

  return merged;
}

export interface GatewayConfig {
  baseURL?: string;
  apiKey: string;
}

export interface CustomResponsesProviderConfig {
  baseURL: string;
  apiKey: string;
  model: string;
  contextWindow?: number;
}

export interface GatewayOptions {
  config?: GatewayConfig;
  providerOptionsOverrides?: ProviderOptionsByProvider;
  appName?: string;
  appUrl?: string;
}

interface GatewayProviderOptions {
  config?: GatewayConfig;
  appName?: string;
  appUrl?: string;
}

export type { GatewayModelId, LanguageModel, JSONValue };

export function resolveGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
): GatewayConfig | undefined {
  const apiKey = environment.AI_GATEWAY_API_KEY?.trim();
  const baseURL = environment.AI_GATEWAY_BASE_URL?.trim();

  if (baseURL && !apiKey) {
    throw new Error(
      "AI_GATEWAY_API_KEY is required when AI_GATEWAY_BASE_URL is configured",
    );
  }
  if (!apiKey) {
    return undefined;
  }

  return {
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  };
}

export function resolveCustomResponsesProviderConfig(
  environment: NodeJS.ProcessEnv = process.env,
): CustomResponsesProviderConfig | undefined {
  const baseURL = environment.CUSTOM_PROVIDER_BASE_URL?.trim();
  const apiKey = environment.CUSTOM_PROVIDER_API_KEY?.trim();
  const model = environment.CUSTOM_PROVIDER_MODEL?.trim();
  const configured = [baseURL, apiKey, model].filter(Boolean).length;

  if (configured === 0) {
    return undefined;
  }
  if (!baseURL || !apiKey || !model) {
    throw new Error(
      "CUSTOM_PROVIDER_BASE_URL, CUSTOM_PROVIDER_API_KEY, and CUSTOM_PROVIDER_MODEL must be configured together",
    );
  }

  const rawContextWindow = environment.CUSTOM_PROVIDER_CONTEXT_WINDOW?.trim();
  const parsedContextWindow = Number(rawContextWindow);
  const contextWindow =
    rawContextWindow &&
    Number.isSafeInteger(parsedContextWindow) &&
    parsedContextWindow > 0
      ? parsedContextWindow
      : undefined;

  return {
    baseURL,
    apiKey,
    model,
    ...(contextWindow ? { contextWindow } : {}),
  };
}

export function createConfiguredGatewayProvider(
  options: GatewayProviderOptions = {},
) {
  const { config, appName, appUrl } = options;
  const resolvedConfig = config ?? resolveGatewayConfig();
  const headers = {
    "http-referer":
      appUrl ??
      process.env.APP_URL ??
      process.env.NEXT_PUBLIC_APP_URL ??
      "https://open-agents.dev",
    "x-title": appName ?? "Open Agents",
  };

  return createGateway({
    ...resolvedConfig,
    headers,
  });
}

export function shouldApplyOpenAIReasoningDefaults(modelId: string): boolean {
  return modelId.startsWith("openai/gpt-5");
}

function shouldApplyOpenAITextVerbosityDefaults(modelId: string): boolean {
  return modelId.startsWith("openai/gpt-5.4");
}

export function getProviderOptionsForModel(
  modelId: string,
  providerOptionsOverrides?: ProviderOptionsByProvider,
): ProviderOptionsByProvider {
  const defaultProviderOptions: ProviderOptionsByProvider = {};

  // Apply anthropic defaults
  if (modelId.startsWith("anthropic/")) {
    defaultProviderOptions.anthropic = toProviderOptionsRecord(
      getAnthropicSettings(modelId),
    );
  }

  // OpenAI model responses should never be persisted.
  if (modelId.startsWith("openai/")) {
    defaultProviderOptions.openai = toProviderOptionsRecord({
      store: false,
    } satisfies OpenAIResponsesProviderOptions);
  }

  // Apply OpenAI defaults for all GPT-5 variants to expose encrypted reasoning content.
  // This avoids Responses API failures when `store: false`, e.g.:
  // "Item with id 'rs_...' not found. Items are not persisted when `store` is set to false."
  if (shouldApplyOpenAIReasoningDefaults(modelId)) {
    defaultProviderOptions.openai = mergeRecords(
      defaultProviderOptions.openai ?? {},
      toProviderOptionsRecord({
        reasoningSummary: "detailed",
        include: ["reasoning.encrypted_content"],
      } satisfies OpenAIResponsesProviderOptions),
    );
  }

  if (shouldApplyOpenAITextVerbosityDefaults(modelId)) {
    defaultProviderOptions.openai = mergeRecords(
      defaultProviderOptions.openai ?? {},
      toProviderOptionsRecord({
        textVerbosity: "low",
      } satisfies OpenAIResponsesProviderOptions),
    );
  }

  const providerOptions = mergeProviderOptions(
    defaultProviderOptions,
    providerOptionsOverrides,
  );

  // Enforce OpenAI non-persistence even when custom provider overrides are present.
  if (modelId.startsWith("openai/")) {
    providerOptions.openai = mergeRecords(
      providerOptions.openai ?? {},
      toProviderOptionsRecord({
        store: false,
      } satisfies OpenAIResponsesProviderOptions),
    );
  }

  return providerOptions;
}

export function gateway(
  modelId: GatewayModelId,
  options: GatewayOptions = {},
): LanguageModel {
  const { config, providerOptionsOverrides, appName, appUrl } = options;
  const customProviderConfig = config
    ? undefined
    : resolveCustomResponsesProviderConfig();

  if (customProviderConfig) {
    const customProvider = createOpenAI({
      name: "openai",
      baseURL: customProviderConfig.baseURL,
      apiKey: customProviderConfig.apiKey,
    });
    let customModel: LanguageModel = customProvider.responses(
      customProviderConfig.model,
    );
    const customProviderOptions = mergeProviderOptions(
      {
        openai: toProviderOptionsRecord({
          store: false,
        } satisfies OpenAIResponsesProviderOptions),
      },
      providerOptionsOverrides,
    );

    customModel = wrapLanguageModel({
      model: customModel,
      middleware: defaultSettingsMiddleware({
        settings: { providerOptions: customProviderOptions },
      }),
    });
    return customModel;
  }

  const baseGateway = createConfiguredGatewayProvider({
    config,
    appName,
    appUrl,
  });

  let model: LanguageModel = baseGateway(modelId);

  const providerOptions = getProviderOptionsForModel(
    modelId,
    providerOptionsOverrides,
  );

  if (Object.keys(providerOptions).length > 0) {
    model = wrapLanguageModel({
      model,
      middleware: defaultSettingsMiddleware({
        settings: { providerOptions },
      }),
    });
  }

  return model;
}
