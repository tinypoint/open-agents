import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const standaloneServerDirectory = join(
  process.cwd(),
  ".next",
  "standalone",
  "apps",
  "web",
  ".next",
  "server",
);

async function main(): Promise<void> {
  let hasProviderSelection = false;
  let hasPostgresWorldImplementation = false;

  const pendingDirectories = [standaloneServerDirectory];
  while (pendingDirectories.length > 0) {
    const directory = pendingDirectories.pop();
    if (!directory) {
      continue;
    }

    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        pendingDirectories.push(path);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".js")) {
        continue;
      }

      const source = await readFile(path, "utf8");
      hasProviderSelection ||= source.includes("@workflow/world-postgres");
      hasPostgresWorldImplementation ||=
        source.includes("WORKFLOW_POSTGRES_MAX_POOL_SIZE") &&
        source.includes("workflow_stream_chunks");

      if (hasProviderSelection && hasPostgresWorldImplementation) {
        break;
      }
    }

    if (hasProviderSelection && hasPostgresWorldImplementation) {
      break;
    }
  }

  if (!hasProviderSelection || !hasPostgresWorldImplementation) {
    throw new Error(
      "Next standalone output does not contain the PostgreSQL Workflow World runtime",
    );
  }

  console.log("PostgreSQL Workflow World is present in standalone output");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
