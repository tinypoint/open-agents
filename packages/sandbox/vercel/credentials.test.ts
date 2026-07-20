import { describe, expect, test } from "bun:test";
import {
  resolveVercelSandboxAccessCredentials,
  sanitizeVercelSandboxCredentialError,
} from "./credentials";

describe("resolveVercelSandboxAccessCredentials", () => {
  test("preserves SDK OIDC discovery when the access triple is absent", () => {
    expect(resolveVercelSandboxAccessCredentials({})).toBeUndefined();
  });

  test("returns a trimmed complete access credential triple", () => {
    expect(
      resolveVercelSandboxAccessCredentials({
        VERCEL_SANDBOX_ACCESS_TOKEN: " access-token ",
        VERCEL_SANDBOX_TEAM_ID: " team-id ",
        VERCEL_SANDBOX_PROJECT_ID: " project-id ",
      }),
    ).toEqual({
      token: "access-token",
      teamId: "team-id",
      projectId: "project-id",
    });
  });

  test("rejects partial credentials without disclosing the token", () => {
    const token = "highly-sensitive-access-token";

    expect(() =>
      resolveVercelSandboxAccessCredentials({
        VERCEL_SANDBOX_ACCESS_TOKEN: token,
      }),
    ).toThrow("must be configured together");

    try {
      resolveVercelSandboxAccessCredentials({
        VERCEL_SANDBOX_ACCESS_TOKEN: token,
      });
    } catch (error) {
      expect(String(error)).not.toContain(token);
    }
  });

  test("redacts access tokens from provider errors", () => {
    const token = "highly-sensitive-access-token";
    const sanitized = sanitizeVercelSandboxCredentialError(
      new Error(`provider rejected ${token}`),
      token,
    );

    expect(sanitized.message).toBe("provider rejected [redacted]");
    expect(sanitized.stack).not.toContain(token);
  });
});
