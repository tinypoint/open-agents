import { afterEach, describe, expect, test } from "bun:test";
import { isInternalSmokeAuthorized } from "./internal-smoke-auth";

const originalToken = process.env.K8S_SMOKE_TOKEN;

afterEach(() => {
  if (originalToken === undefined) {
    delete process.env.K8S_SMOKE_TOKEN;
  } else {
    process.env.K8S_SMOKE_TOKEN = originalToken;
  }
});

function request(token?: string): Request {
  return new Request("http://localhost/api/internal/k8s-smoke", {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
}

describe("isInternalSmokeAuthorized", () => {
  test("stays disabled when K8S_SMOKE_TOKEN is absent", () => {
    delete process.env.K8S_SMOKE_TOKEN;
    expect(isInternalSmokeAuthorized(request("anything"))).toBe(false);
  });

  test("requires an exact bearer token", () => {
    process.env.K8S_SMOKE_TOKEN = "configured-smoke-token";
    expect(isInternalSmokeAuthorized(request())).toBe(false);
    expect(isInternalSmokeAuthorized(request("wrong"))).toBe(false);
    expect(isInternalSmokeAuthorized(request("configured-smoke-token"))).toBe(
      true,
    );
  });
});
