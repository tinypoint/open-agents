import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function requireFile(path: string): void {
  if (!existsSync(path)) {
    throw new Error(`Required migrator artifact is missing: ${path}`);
  }
}

function requireMigrationDirectory(path: string, label: string): void {
  requireFile(join(path, "meta", "_journal.json"));

  if (!readdirSync(path).some((entry) => entry.endsWith(".sql"))) {
    throw new Error(
      `${label} migration directory contains no SQL files: ${path}`,
    );
  }
}

const webRoot = process.cwd();
const appMigrations = join(webRoot, "lib", "db", "migrations");
const workflowCli = fileURLToPath(
  import.meta.resolve("@workflow/world-postgres/cli"),
);
const workflowPackageRoot = dirname(dirname(workflowCli));
const workflowMigrations = join(
  workflowPackageRoot,
  "src",
  "drizzle",
  "migrations",
);

requireFile(join(webRoot, "scripts", "release-migrate.ts"));
requireFile(join(webRoot, "lib", "db", "migrate.ts"));
requireFile(join(webRoot, "scripts", "workflow-postgres-bootstrap.ts"));
requireFile(join(webRoot, "scripts", "k8s-chat-stream-cas-smoke.ts"));
requireFile(join(workflowPackageRoot, "package.json"));
requireFile(workflowCli);
requireMigrationDirectory(appMigrations, "Application");
requireMigrationDirectory(workflowMigrations, "Workflow");

console.log("Migrator artifacts are complete");
