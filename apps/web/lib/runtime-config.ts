import { resolveAppUrl } from "./app-url";
import { getRedisUrl } from "./redis";

type RuntimeEnvironment = NodeJS.ProcessEnv;

export const POSTGRES_WORKFLOW_WORLD = "@workflow/world-postgres";
const SANDBOX_ACCESS_CREDENTIAL_NAMES = [
  "VERCEL_SANDBOX_ACCESS_TOKEN",
  "VERCEL_SANDBOX_TEAM_ID",
  "VERCEL_SANDBOX_PROJECT_ID",
] as const;

function isConfigured(value?: string): boolean {
  return Boolean(value?.trim());
}

function isVercelGatewayAuthenticationAvailable(
  environment: RuntimeEnvironment,
): boolean {
  return isConfigured(environment.VERCEL_OIDC_TOKEN);
}

function validatePositiveInteger(
  environment: RuntimeEnvironment,
  name: string,
  errors: string[],
): void {
  const value = environment[name]?.trim();
  if (!value) {
    return;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    errors.push(`${name} must be a positive integer`);
  }
}

function getPositiveInteger(value?: string): number | null {
  const parsed = Number(value?.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function getRuntimeConfigurationErrors(
  environment: RuntimeEnvironment = process.env,
): string[] {
  const errors: string[] = [];

  if (!isConfigured(environment.POSTGRES_URL)) {
    errors.push("POSTGRES_URL is required");
  }
  if (!isConfigured(environment.BETTER_AUTH_SECRET)) {
    errors.push("BETTER_AUTH_SECRET is required");
  }

  const isProduction = environment.NODE_ENV === "production";
  if (!isProduction) {
    return errors;
  }

  const usesVercelSandbox =
    environment.SANDBOX_PROVIDER?.trim() !== "opensandbox";
  if (!resolveAppUrl(environment)) {
    errors.push("APP_URL or NEXT_PUBLIC_APP_URL is required");
  }
  if (!getRedisUrlForEnvironment(environment)) {
    errors.push("REDIS_URL or KV_URL is required in production");
  }

  const workflowTarget = environment.WORKFLOW_TARGET_WORLD?.trim();
  const isVercelDeployment = environment.VERCEL === "1";
  const configuredSandboxAccessCredentials =
    SANDBOX_ACCESS_CREDENTIAL_NAMES.filter((name) =>
      isConfigured(environment[name]),
    ).length;
  const hasSandboxAccessCredentials =
    configuredSandboxAccessCredentials ===
    SANDBOX_ACCESS_CREDENTIAL_NAMES.length;
  const hasSandboxOidcCredentials = isConfigured(environment.VERCEL_OIDC_TOKEN);

  if (
    usesVercelSandbox &&
    configuredSandboxAccessCredentials > 0 &&
    !hasSandboxAccessCredentials
  ) {
    errors.push(
      `${SANDBOX_ACCESS_CREDENTIAL_NAMES.join(", ")} must be configured together`,
    );
  }
  if (
    usesVercelSandbox &&
    !isVercelDeployment &&
    !hasSandboxAccessCredentials &&
    !hasSandboxOidcCredentials
  ) {
    errors.push(
      "Vercel Sandbox requires the access credential triple or VERCEL_OIDC_TOKEN outside Vercel",
    );
  }

  if (!workflowTarget && !isVercelDeployment) {
    errors.push(
      `WORKFLOW_TARGET_WORLD must be ${POSTGRES_WORKFLOW_WORLD} outside Vercel`,
    );
  } else if (
    workflowTarget &&
    workflowTarget !== POSTGRES_WORKFLOW_WORLD &&
    !isVercelDeployment
  ) {
    errors.push(
      `WORKFLOW_TARGET_WORLD must be ${POSTGRES_WORKFLOW_WORLD} outside Vercel`,
    );
  }

  if (
    workflowTarget === POSTGRES_WORKFLOW_WORLD &&
    !isConfigured(environment.WORKFLOW_POSTGRES_URL)
  ) {
    errors.push(
      "WORKFLOW_POSTGRES_URL is required for PostgreSQL Workflow World",
    );
  }
  if (
    workflowTarget === POSTGRES_WORKFLOW_WORLD &&
    !isConfigured(environment.WORKFLOW_POSTGRES_JOB_PREFIX)
  ) {
    errors.push(
      "WORKFLOW_POSTGRES_JOB_PREFIX is required for PostgreSQL Workflow World",
    );
  }
  validatePositiveInteger(
    environment,
    "WORKFLOW_POSTGRES_WORKER_CONCURRENCY",
    errors,
  );
  validatePositiveInteger(
    environment,
    "WORKFLOW_POSTGRES_MAX_POOL_SIZE",
    errors,
  );
  const workerConcurrency = getPositiveInteger(
    environment.WORKFLOW_POSTGRES_WORKER_CONCURRENCY,
  );
  const maxPoolSize = getPositiveInteger(
    environment.WORKFLOW_POSTGRES_MAX_POOL_SIZE,
  );
  if (
    workerConcurrency !== null &&
    maxPoolSize !== null &&
    maxPoolSize < workerConcurrency + 2
  ) {
    errors.push(
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE must be at least WORKFLOW_POSTGRES_WORKER_CONCURRENCY + 2",
    );
  }

  const gatewayApiKeyConfigured = isConfigured(environment.AI_GATEWAY_API_KEY);
  const gatewayBaseUrlConfigured = isConfigured(
    environment.AI_GATEWAY_BASE_URL,
  );
  const customProviderSettings = [
    environment.CUSTOM_PROVIDER_BASE_URL,
    environment.CUSTOM_PROVIDER_API_KEY,
    environment.CUSTOM_PROVIDER_MODEL,
  ];
  const configuredCustomProviderSettings = customProviderSettings.filter(
    (value) => isConfigured(value),
  ).length;
  const customProviderConfigured = configuredCustomProviderSettings === 3;
  if (configuredCustomProviderSettings > 0 && !customProviderConfigured) {
    errors.push(
      "CUSTOM_PROVIDER_BASE_URL, CUSTOM_PROVIDER_API_KEY, and CUSTOM_PROVIDER_MODEL must be configured together",
    );
  } else if (
    !customProviderConfigured &&
    gatewayBaseUrlConfigured &&
    !gatewayApiKeyConfigured
  ) {
    errors.push("AI_GATEWAY_API_KEY is required with AI_GATEWAY_BASE_URL");
  } else if (
    !customProviderConfigured &&
    !gatewayApiKeyConfigured &&
    !isVercelGatewayAuthenticationAvailable(environment)
  ) {
    errors.push(
      "AI_GATEWAY_API_KEY is required outside Vercel OIDC deployments",
    );
  }

  return errors;
}

export function getRedisUrlForEnvironment(
  environment: RuntimeEnvironment,
): string | null {
  if (environment === process.env) {
    return getRedisUrl();
  }

  return environment.REDIS_URL?.trim() || environment.KV_URL?.trim() || null;
}
