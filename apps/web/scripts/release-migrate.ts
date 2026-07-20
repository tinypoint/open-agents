import process from "node:process";

const migration = process.argv[2];

switch (migration) {
  case "app":
    await import("../lib/db/migrate.ts");
    break;
  case "workflow":
    await import("./workflow-postgres-bootstrap.ts");
    break;
  default:
    console.error("Usage: node scripts/release-migrate.ts <app|workflow>");
    process.exitCode = 2;
}
