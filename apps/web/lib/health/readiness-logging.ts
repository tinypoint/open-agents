import {
  serverLog,
  type ServerLogLevel,
} from "@open-agents/shared/lib/server-logger";
import type { ReadinessResult } from "./readiness";

type LogFunction = (
  level: ServerLogLevel,
  event: string,
  fields?: Record<string, unknown>,
) => void;

type ReadinessLogState = {
  failureFingerprint?: string;
  lastFailureLogAt?: number;
};

const DEFAULT_THROTTLE_MS = 60_000;
const stateSymbol = Symbol.for("@open-agents/readiness-log-state");
const globalState = globalThis as Record<PropertyKey, unknown>;

function getState(): ReadinessLogState {
  let state = globalState[stateSymbol] as ReadinessLogState | undefined;
  if (!state) {
    state = {};
    globalState[stateSymbol] = state;
  }
  return state;
}

function getThrottleMs(environment: NodeJS.ProcessEnv): number {
  const configured = Number(environment.READINESS_LOG_THROTTLE_MS);
  return Number.isFinite(configured) && configured >= 1000
    ? configured
    : DEFAULT_THROTTLE_MS;
}

export function logReadinessResult(
  result: ReadinessResult,
  environment: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
  log: LogFunction = serverLog,
): void {
  const state = getState();
  if (result.ready) {
    if (state.failureFingerprint) {
      log("info", "health.readiness.recovered", { checks: result.checks });
    }
    state.failureFingerprint = undefined;
    state.lastFailureLogAt = undefined;
    return;
  }

  const fingerprint = JSON.stringify({
    checks: result.checks,
    configurationErrors: result.configurationErrors,
  });
  const stateChanged = fingerprint !== state.failureFingerprint;
  const throttleElapsed =
    state.lastFailureLogAt === undefined ||
    now - state.lastFailureLogAt >= getThrottleMs(environment);
  if (!stateChanged && !throttleElapsed) {
    return;
  }

  log("warn", "health.readiness.failed", {
    checks: result.checks,
    configurationErrors: result.configurationErrors,
  });
  state.failureFingerprint = fingerprint;
  state.lastFailureLogAt = now;
}

export function resetReadinessLogStateForTesting(): void {
  delete globalState[stateSymbol];
}
