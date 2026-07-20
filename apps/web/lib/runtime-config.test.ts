import { describe, expect, test } from "bun:test";
import { getRuntimeConfigurationErrors } from "./runtime-config";

const productionEnvironment = {
  NODE_ENV: "production",
  POSTGRES_URL: "postgres://database/open-agents",
  BETTER_AUTH_SECRET: "secret",
  APP_URL: "https://agents.example.com",
  REDIS_URL: "redis://redis:6379",
  AI_GATEWAY_API_KEY: "gateway-key",
  VERCEL_SANDBOX_ACCESS_TOKEN: "sandbox-access-token",
  VERCEL_SANDBOX_TEAM_ID: "sandbox-team",
  VERCEL_SANDBOX_PROJECT_ID: "sandbox-project",
  WORKFLOW_TARGET_WORLD: "@workflow/world-postgres",
  WORKFLOW_POSTGRES_URL: "postgres://workflow-database/open-agents",
  WORKFLOW_POSTGRES_JOB_PREFIX: "open-agents",
  WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "10",
  WORKFLOW_POSTGRES_MAX_POOL_SIZE: "12",
} as NodeJS.ProcessEnv;

describe("runtime configuration", () => {
  test("accepts the Kubernetes production baseline", () => {
    expect(getRuntimeConfigurationErrors(productionEnvironment)).toEqual([]);
  });

  test("requires external state and gateway authentication in production", () => {
    expect(getRuntimeConfigurationErrors({ NODE_ENV: "production" })).toEqual([
      "POSTGRES_URL is required",
      "BETTER_AUTH_SECRET is required",
      "APP_URL or NEXT_PUBLIC_APP_URL is required",
      "REDIS_URL or KV_URL is required in production",
      "Vercel Sandbox requires the access credential triple or VERCEL_OIDC_TOKEN outside Vercel",
      "WORKFLOW_TARGET_WORLD must be @workflow/world-postgres outside Vercel",
      "AI_GATEWAY_API_KEY is required outside Vercel OIDC deployments",
    ]);
  });

  test("keeps Vercel OIDC and URL compatibility", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        APP_URL: undefined,
        AI_GATEWAY_API_KEY: undefined,
        VERCEL_URL: "agents.vercel.app",
        VERCEL: "1",
        VERCEL_OIDC_TOKEN: "oidc-token",
        WORKFLOW_TARGET_WORLD: undefined,
        WORKFLOW_POSTGRES_URL: undefined,
      }),
    ).toEqual([]);
  });

  test("accepts OIDC Sandbox authentication outside Vercel", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        VERCEL_SANDBOX_ACCESS_TOKEN: undefined,
        VERCEL_SANDBOX_TEAM_ID: undefined,
        VERCEL_SANDBOX_PROJECT_ID: undefined,
        VERCEL_OIDC_TOKEN: "oidc-token",
      }),
    ).toEqual([]);
  });

  test("does not require Vercel credentials for OpenSandbox", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        SANDBOX_PROVIDER: "opensandbox",
        VERCEL_SANDBOX_ACCESS_TOKEN: undefined,
        VERCEL_SANDBOX_TEAM_ID: undefined,
        VERCEL_SANDBOX_PROJECT_ID: undefined,
      }),
    ).toEqual([]);
  });

  test("rejects partial Sandbox access credentials without leaking them", () => {
    const token = "sensitive-sandbox-token";
    const errors = getRuntimeConfigurationErrors({
      ...productionEnvironment,
      VERCEL_SANDBOX_ACCESS_TOKEN: token,
      VERCEL_SANDBOX_TEAM_ID: undefined,
      VERCEL_SANDBOX_PROJECT_ID: undefined,
    });

    expect(errors).toContain(
      "VERCEL_SANDBOX_ACCESS_TOKEN, VERCEL_SANDBOX_TEAM_ID, VERCEL_SANDBOX_PROJECT_ID must be configured together",
    );
    expect(errors.join(" ")).not.toContain(token);
  });

  test("rejects a custom gateway URL without an API key", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        AI_GATEWAY_API_KEY: undefined,
        AI_GATEWAY_BASE_URL: "https://gateway.example.com/v1/ai",
      }),
    ).toContain("AI_GATEWAY_API_KEY is required with AI_GATEWAY_BASE_URL");
  });

  test("requires the Workflow database for PostgreSQL World", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        WORKFLOW_POSTGRES_URL: undefined,
      }),
    ).toContain(
      "WORKFLOW_POSTGRES_URL is required for PostgreSQL Workflow World",
    );
  });

  test("validates Workflow worker and pool sizes", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "0",
        WORKFLOW_POSTGRES_MAX_POOL_SIZE: "many",
      }),
    ).toEqual([
      "WORKFLOW_POSTGRES_WORKER_CONCURRENCY must be a positive integer",
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE must be a positive integer",
    ]);
  });

  test("requires a stable Workflow queue namespace", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        WORKFLOW_POSTGRES_JOB_PREFIX: undefined,
      }),
    ).toContain(
      "WORKFLOW_POSTGRES_JOB_PREFIX is required for PostgreSQL Workflow World",
    );
  });

  test("requires enough Workflow pool connections for worker concurrency", () => {
    expect(
      getRuntimeConfigurationErrors({
        ...productionEnvironment,
        WORKFLOW_POSTGRES_WORKER_CONCURRENCY: "10",
        WORKFLOW_POSTGRES_MAX_POOL_SIZE: "11",
      }),
    ).toContain(
      "WORKFLOW_POSTGRES_MAX_POOL_SIZE must be at least WORKFLOW_POSTGRES_WORKER_CONCURRENCY + 2",
    );
  });
});
