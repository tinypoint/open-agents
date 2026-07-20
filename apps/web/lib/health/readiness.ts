import Redis, { type RedisOptions } from "ioredis";
import postgres from "postgres";
import { getRedisConnectionOptions } from "../redis";
import {
  getRedisUrlForEnvironment,
  getRuntimeConfigurationErrors,
  POSTGRES_WORKFLOW_WORLD,
} from "../runtime-config";

export type ReadinessCheckStatus = "ok" | "failed" | "not_configured";

export interface ReadinessResult {
  ready: boolean;
  checks: {
    configuration: ReadinessCheckStatus;
    database: ReadinessCheckStatus;
    workflowDatabase: ReadinessCheckStatus;
    redis: ReadinessCheckStatus;
  };
  configurationErrors: string[];
}

interface ReadinessDependencies {
  checkDatabase: (url: string) => Promise<void>;
  checkWorkflowDatabase: (url: string) => Promise<void>;
  checkRedis: (url: string) => Promise<void>;
}

const DEFAULT_READINESS_TIMEOUT_MS = 3000;

function getReadinessTimeoutMs(environment: NodeJS.ProcessEnv): number {
  const configured = Number.parseInt(
    environment.READINESS_TIMEOUT_MS ?? "",
    10,
  );
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_READINESS_TIMEOUT_MS;
}

async function withTimeout(
  operation: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(
      () => reject(new Error(`Readiness probe timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  try {
    await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

async function runReadOnlyProbe(url: string, query: string): Promise<void> {
  const client = postgres(url, {
    connect_timeout: 2,
    idle_timeout: 2,
    max: 1,
  });

  try {
    await client.unsafe(query);
  } finally {
    await client.end({ timeout: 1 });
  }
}

async function checkBusinessDatabase(url: string): Promise<void> {
  await runReadOnlyProbe(url, "SELECT 1 FROM public.accounts LIMIT 1");
}

async function checkWorkflowDatabase(url: string): Promise<void> {
  await runReadOnlyProbe(url, "SELECT 1 FROM workflow.workflow_runs LIMIT 1");
}

async function checkRedis(url: string): Promise<void> {
  const client = new Redis({
    ...(getRedisConnectionOptions(url) as RedisOptions),
    connectTimeout: 2000,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  client.on("error", () => {
    // The readiness result reports the failure without duplicating connection logs.
  });

  try {
    await client.connect();
    await client.ping();
  } finally {
    client.disconnect();
  }
}

const defaultDependencies: ReadinessDependencies = {
  checkDatabase: checkBusinessDatabase,
  checkWorkflowDatabase,
  checkRedis,
};

export async function checkReadiness(
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: ReadinessDependencies = defaultDependencies,
): Promise<ReadinessResult> {
  const configurationErrors = getRuntimeConfigurationErrors(environment);
  const timeoutMs = getReadinessTimeoutMs(environment);
  const databaseUrl = environment.POSTGRES_URL?.trim();
  const workflowDatabaseUrl = environment.WORKFLOW_POSTGRES_URL?.trim();
  const requiresWorkflowDatabase =
    environment.WORKFLOW_TARGET_WORLD?.trim() === POSTGRES_WORKFLOW_WORLD;
  const redisUrl = getRedisUrlForEnvironment(environment);

  const checks: ReadinessResult["checks"] = {
    configuration: configurationErrors.length === 0 ? "ok" : "failed",
    database: databaseUrl ? "failed" : "not_configured",
    workflowDatabase: workflowDatabaseUrl ? "failed" : "not_configured",
    redis: redisUrl ? "failed" : "not_configured",
  };

  const probes: Promise<void>[] = [];
  if (databaseUrl) {
    probes.push(
      withTimeout(dependencies.checkDatabase(databaseUrl), timeoutMs)
        .then(() => {
          checks.database = "ok";
        })
        .catch(() => {
          checks.database = "failed";
        }),
    );
  }
  if (workflowDatabaseUrl) {
    probes.push(
      withTimeout(
        dependencies.checkWorkflowDatabase(workflowDatabaseUrl),
        timeoutMs,
      )
        .then(() => {
          checks.workflowDatabase = "ok";
        })
        .catch(() => {
          checks.workflowDatabase = "failed";
        }),
    );
  }
  if (redisUrl) {
    probes.push(
      withTimeout(dependencies.checkRedis(redisUrl), timeoutMs)
        .then(() => {
          checks.redis = "ok";
        })
        .catch(() => {
          checks.redis = "failed";
        }),
    );
  }

  await Promise.all(probes);

  return {
    ready:
      checks.configuration === "ok" &&
      checks.database === "ok" &&
      (!requiresWorkflowDatabase || checks.workflowDatabase === "ok") &&
      (environment.NODE_ENV !== "production" || checks.redis === "ok"),
    checks,
    configurationErrors,
  };
}
