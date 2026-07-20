import { afterEach, describe, expect, test } from "bun:test";
import { serverLog } from "./server-logger";

const originalConsoleError = console.error;
const originalEnvironment = {
  SERVICE_NAME: process.env.SERVICE_NAME,
  POD_NAME: process.env.POD_NAME,
  POD_NAMESPACE: process.env.POD_NAMESPACE,
  POD_UID: process.env.POD_UID,
  DEPLOYMENT_VERSION: process.env.DEPLOYMENT_VERSION,
  TEST_API_TOKEN: process.env.TEST_API_TOKEN,
};

afterEach(() => {
  console.error = originalConsoleError;
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("serverLog", () => {
  test("emits one JSON record with Kubernetes identity", () => {
    process.env.SERVICE_NAME = "trading-api";
    process.env.POD_NAME = "pod-a";
    process.env.POD_NAMESPACE = "agents";
    process.env.POD_UID = "pod-uid";
    process.env.DEPLOYMENT_VERSION = "git-sha";
    let line = "";
    console.error = (value?: unknown) => {
      line = String(value);
    };

    serverLog("error", "test.failed", { attempt: 2 });

    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      event: "test.failed",
      service: "trading-api",
      podName: "pod-a",
      podNamespace: "agents",
      podUid: "pod-uid",
      deploymentVersion: "git-sha",
      attempt: 2,
    });
  });

  test("redacts sensitive fields, URL credentials, and configured tokens", () => {
    const token = "super-sensitive-token";
    process.env.TEST_API_TOKEN = token;
    let line = "";
    console.error = (value?: unknown) => {
      line = String(value);
    };

    serverLog("error", "provider.failed", {
      accessToken: token,
      error: new Error(
        `request Bearer ${token} failed at postgres://user:password@db/app?token=${token}`,
      ),
    });

    expect(line).not.toContain(token);
    expect(line).not.toContain("user:password");
    expect(line).toContain("[redacted]");
  });

  test("serializes circular error causes safely", () => {
    let line = "";
    console.error = (value?: unknown) => {
      line = String(value);
    };
    const fields: Record<string, unknown> = {};
    fields.self = fields;

    serverLog("error", "circular", fields);

    expect(JSON.parse(line).self).toBe("[circular]");
  });
});
