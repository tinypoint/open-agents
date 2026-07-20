import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("application migration command", () => {
  test("fails when POSTGRES_URL is missing", () => {
    const result = spawnSync("node", ["lib/db/migrate.ts"], {
      cwd: webRoot,
      encoding: "utf8",
      env: { ...process.env, POSTGRES_URL: "" },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "POSTGRES_URL is required to apply application migrations",
    );
    expect(result.stdout).not.toContain("skipping migrations");
  });
});
