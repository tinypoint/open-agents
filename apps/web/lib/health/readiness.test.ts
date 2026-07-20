import { describe, expect, mock, test } from "bun:test";
import { checkReadiness } from "./readiness";

const environment = {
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
} as NodeJS.ProcessEnv;

describe("readiness checks", () => {
  test("reports ready after both external dependencies respond", async () => {
    const checkDatabase = mock(async () => undefined);
    const checkWorkflowDatabase = mock(async () => undefined);
    const checkRedis = mock(async () => undefined);

    const result = await checkReadiness(environment, {
      checkDatabase,
      checkWorkflowDatabase,
      checkRedis,
    });

    expect(result).toEqual({
      ready: true,
      checks: {
        configuration: "ok",
        database: "ok",
        workflowDatabase: "ok",
        redis: "ok",
      },
      configurationErrors: [],
    });
    expect(checkDatabase).toHaveBeenCalledWith(environment.POSTGRES_URL);
    expect(checkWorkflowDatabase).toHaveBeenCalledWith(
      environment.WORKFLOW_POSTGRES_URL,
    );
    expect(checkRedis).toHaveBeenCalledWith(environment.REDIS_URL);
  });

  test("fails when PostgreSQL is unavailable", async () => {
    const result = await checkReadiness(environment, {
      checkDatabase: async () => {
        throw new Error("database unavailable");
      },
      checkWorkflowDatabase: async () => undefined,
      checkRedis: async () => undefined,
    });

    expect(result.ready).toBe(false);
    expect(result.checks.database).toBe("failed");
    expect(result.checks.redis).toBe("ok");
  });

  test("fails production readiness when Redis is unavailable", async () => {
    const result = await checkReadiness(environment, {
      checkDatabase: async () => undefined,
      checkWorkflowDatabase: async () => undefined,
      checkRedis: async () => {
        throw new Error("redis unavailable");
      },
    });

    expect(result.ready).toBe(false);
    expect(result.checks.redis).toBe("failed");
  });

  test("fails readiness when Sandbox authentication is missing", async () => {
    const result = await checkReadiness(
      {
        ...environment,
        VERCEL_SANDBOX_ACCESS_TOKEN: undefined,
        VERCEL_SANDBOX_TEAM_ID: undefined,
        VERCEL_SANDBOX_PROJECT_ID: undefined,
      },
      {
        checkDatabase: async () => undefined,
        checkWorkflowDatabase: async () => undefined,
        checkRedis: async () => undefined,
      },
    );

    expect(result.ready).toBe(false);
    expect(result.checks.configuration).toBe("failed");
    expect(result.configurationErrors).toContain(
      "Vercel Sandbox requires the access credential triple or VERCEL_OIDC_TOKEN outside Vercel",
    );
  });

  test("bounds dependency probe latency", async () => {
    const result = await checkReadiness(
      { ...environment, READINESS_TIMEOUT_MS: "5" },
      {
        checkDatabase: () => new Promise(() => undefined),
        checkWorkflowDatabase: async () => undefined,
        checkRedis: async () => undefined,
      },
    );

    expect(result.ready).toBe(false);
    expect(result.checks.database).toBe("failed");
  });

  test("checks Workflow PostgreSQL separately from the business database", async () => {
    const sharedDatabaseEnvironment = {
      ...environment,
      WORKFLOW_POSTGRES_URL: environment.POSTGRES_URL,
    };
    const checkDatabase = mock(async () => undefined);
    const checkWorkflowDatabase = mock(async () => {
      throw new Error("workflow schema database unavailable");
    });

    const result = await checkReadiness(sharedDatabaseEnvironment, {
      checkDatabase,
      checkWorkflowDatabase,
      checkRedis: async () => undefined,
    });

    expect(checkDatabase).toHaveBeenCalledTimes(1);
    expect(checkWorkflowDatabase).toHaveBeenCalledTimes(1);
    expect(result.ready).toBe(false);
    expect(result.checks.database).toBe("ok");
    expect(result.checks.workflowDatabase).toBe("failed");
  });

  test("fails when PostgreSQL connects but required schemas are missing", async () => {
    const result = await checkReadiness(environment, {
      checkDatabase: async () => {
        throw new Error('relation "public.accounts" does not exist');
      },
      checkWorkflowDatabase: async () => {
        throw new Error('relation "workflow.workflow_runs" does not exist');
      },
      checkRedis: async () => undefined,
    });

    expect(result.ready).toBe(false);
    expect(result.checks.database).toBe("failed");
    expect(result.checks.workflowDatabase).toBe("failed");
  });
});
