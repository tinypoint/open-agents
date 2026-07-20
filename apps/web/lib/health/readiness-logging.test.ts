import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ServerLogLevel } from "@open-agents/shared/lib/server-logger";
import type { ReadinessResult } from "./readiness";
import {
  logReadinessResult,
  resetReadinessLogStateForTesting,
} from "./readiness-logging";

const readyResult: ReadinessResult = {
  ready: true,
  checks: {
    configuration: "ok",
    database: "ok",
    workflowDatabase: "ok",
    redis: "ok",
  },
  configurationErrors: [],
};
const failedResult: ReadinessResult = {
  ...readyResult,
  ready: false,
  checks: { ...readyResult.checks, database: "failed" },
};

afterEach(() => resetReadinessLogStateForTesting());

describe("readiness structured logging", () => {
  test("logs first failure, throttles repeats, and logs state changes", () => {
    const log = mock(
      (
        _level: ServerLogLevel,
        _event: string,
        _fields?: Record<string, unknown>,
      ) => undefined,
    );
    const environment = {
      NODE_ENV: "test",
      READINESS_LOG_THROTTLE_MS: "60000",
    } as NodeJS.ProcessEnv;

    logReadinessResult(failedResult, environment, 100_000, log);
    logReadinessResult(failedResult, environment, 110_000, log);
    logReadinessResult(
      {
        ...failedResult,
        checks: { ...failedResult.checks, redis: "failed" },
      },
      environment,
      111_000,
      log,
    );

    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]?.slice(0, 2)).toEqual([
      "warn",
      "health.readiness.failed",
    ]);
  });

  test("periodically repeats a persistent failure and logs recovery", () => {
    const log = mock(
      (
        _level: ServerLogLevel,
        _event: string,
        _fields?: Record<string, unknown>,
      ) => undefined,
    );
    const environment = {
      NODE_ENV: "test",
      READINESS_LOG_THROTTLE_MS: "60000",
    } as NodeJS.ProcessEnv;

    logReadinessResult(failedResult, environment, 100_000, log);
    logReadinessResult(failedResult, environment, 160_000, log);
    logReadinessResult(readyResult, environment, 161_000, log);
    logReadinessResult(readyResult, environment, 162_000, log);

    expect(log.mock.calls.map((call) => call[1])).toEqual([
      "health.readiness.failed",
      "health.readiness.failed",
      "health.readiness.recovered",
    ]);
  });
});
