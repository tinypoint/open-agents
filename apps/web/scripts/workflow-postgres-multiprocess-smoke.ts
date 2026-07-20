import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWorld } from "@workflow/world-postgres";

const CHILD_MODE_ENV = "OPEN_AGENTS_WORKFLOW_SMOKE_MODE";
const RUN_ID_ENV = "OPEN_AGENTS_WORKFLOW_SMOKE_RUN_ID";
const STREAM_NAME = "multiprocess-smoke";
const EXPECTED_CHUNK = "written-by-process-a";

async function closeWorld(
  world: ReturnType<typeof createWorld>,
): Promise<void> {
  await world.close?.();
}

async function writeFromProcessA(runId: string): Promise<void> {
  const world = createWorld();
  try {
    await world.streams.write(runId, STREAM_NAME, EXPECTED_CHUNK);
    await world.streams.close(runId, STREAM_NAME);
  } finally {
    await closeWorld(world);
  }
}

async function readFromProcessB(runId: string): Promise<void> {
  const world = createWorld();
  try {
    const result = await world.streams.getChunks(runId, STREAM_NAME);
    const decoded = result.data.map((chunk) =>
      new TextDecoder().decode(chunk.data),
    );
    if (!result.done || decoded.join("") !== EXPECTED_CHUNK) {
      throw new Error(
        `Cross-process stream mismatch: ${JSON.stringify({ decoded, done: result.done })}`,
      );
    }
  } finally {
    await closeWorld(world);
  }
}

async function runChild(mode: "write" | "read", runId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [process.argv[1] as string], {
      env: {
        ...process.env,
        [CHILD_MODE_ENV]: mode,
        [RUN_ID_ENV]: runId,
      },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `Workflow smoke ${mode} process failed (${signal ?? `exit ${code}`})`,
        ),
      );
    });
  });
}

async function main(): Promise<void> {
  if (!process.env.WORKFLOW_POSTGRES_URL?.trim()) {
    throw new Error("WORKFLOW_POSTGRES_URL is required");
  }

  const mode = process.env[CHILD_MODE_ENV];
  const runId = process.env[RUN_ID_ENV];
  if (mode === "write" || mode === "read") {
    if (!runId) {
      throw new Error(`${RUN_ID_ENV} is required in child mode`);
    }
    await (mode === "write"
      ? writeFromProcessA(runId)
      : readFromProcessB(runId));
    return;
  }

  const smokeRunId = `open-agents-smoke-${randomUUID()}`;
  await runChild("write", smokeRunId);
  await runChild("read", smokeRunId);
  console.log(
    `Workflow PostgreSQL multi-process smoke passed for ${smokeRunId}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
