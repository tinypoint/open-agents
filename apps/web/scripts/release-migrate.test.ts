import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("release migration entrypoint", () => {
  test("rejects an unspecified migration instead of guessing", () => {
    const result = spawnSync("node", ["scripts/release-migrate.ts"], {
      cwd: webRoot,
      encoding: "utf8",
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("<app|workflow>");
  });

  test("routes app migrations without a shell wrapper", () => {
    const result = spawnSync("node", ["scripts/release-migrate.ts", "app"], {
      cwd: webRoot,
      encoding: "utf8",
      env: { ...process.env, POSTGRES_URL: "" },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "POSTGRES_URL is required to apply application migrations",
    );
  });

  test("routes Workflow bootstrap without a shell wrapper", () => {
    const result = spawnSync(
      "node",
      ["scripts/release-migrate.ts", "workflow"],
      {
        cwd: webRoot,
        encoding: "utf8",
        env: { ...process.env, WORKFLOW_POSTGRES_URL: "" },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("WORKFLOW_POSTGRES_URL is required");
  });
});
