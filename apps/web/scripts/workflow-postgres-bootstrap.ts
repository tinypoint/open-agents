import process from "node:process";

async function main(): Promise<void> {
  if (!process.env.WORKFLOW_POSTGRES_URL?.trim()) {
    throw new Error("WORKFLOW_POSTGRES_URL is required");
  }

  const { setupDatabase } = await import("@workflow/world-postgres/cli");
  await setupDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
