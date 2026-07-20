import { serverLog } from "@open-agents/shared/lib/server-logger";

export type VercelSandboxAccessCredentials = {
  token: string;
  teamId: string;
  projectId: string;
};

type SandboxCredentialEnvironment = Record<string, string | undefined>;

const ACCESS_CREDENTIAL_NAMES = [
  "VERCEL_SANDBOX_ACCESS_TOKEN",
  "VERCEL_SANDBOX_TEAM_ID",
  "VERCEL_SANDBOX_PROJECT_ID",
] as const;

/**
 * Resolve explicit long-lived credentials for non-Vercel runtimes.
 * Undefined preserves the SDK's native VERCEL_OIDC_TOKEN discovery.
 */
export function resolveVercelSandboxAccessCredentials(
  environment: SandboxCredentialEnvironment = process.env,
): VercelSandboxAccessCredentials | undefined {
  const token = environment.VERCEL_SANDBOX_ACCESS_TOKEN?.trim();
  const teamId = environment.VERCEL_SANDBOX_TEAM_ID?.trim();
  const projectId = environment.VERCEL_SANDBOX_PROJECT_ID?.trim();
  const configuredCount = [token, teamId, projectId].filter(Boolean).length;

  if (configuredCount === 0) {
    return undefined;
  }

  if (configuredCount !== ACCESS_CREDENTIAL_NAMES.length) {
    const error = new Error(
      `${ACCESS_CREDENTIAL_NAMES.join(", ")} must be configured together`,
    );
    serverLog("error", "sandbox.credentials.invalid", {
      provider: "vercel",
      configuredFieldCount: configuredCount,
      requiredFieldCount: ACCESS_CREDENTIAL_NAMES.length,
      error,
    });
    throw error;
  }

  return { token: token!, teamId: teamId!, projectId: projectId! };
}

export function sanitizeVercelSandboxCredentialError(
  error: unknown,
  accessToken?: string,
): Error {
  if (!accessToken && error instanceof Error) {
    return error;
  }

  const message = error instanceof Error ? error.message : String(error);
  const sanitizedMessage = accessToken
    ? message.replaceAll(accessToken, "[redacted]")
    : message;
  const sanitized = new Error(sanitizedMessage);
  if (error instanceof Error) {
    sanitized.name = error.name;
  }
  return sanitized;
}
