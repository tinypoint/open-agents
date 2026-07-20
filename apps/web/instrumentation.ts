import { ensureWorkflowWorldStarted } from "@/lib/workflow/world-lifecycle";

export function shouldStartWorkflowWorld(runtime?: string): boolean {
  return runtime !== "edge";
}

export async function register(): Promise<void> {
  if (!shouldStartWorkflowWorld(process.env.NEXT_RUNTIME)) {
    return;
  }

  await ensureWorkflowWorldStarted(async () => {
    const { getWorld, setWorld } = await import("workflow/runtime");
    if (process.env.WORKFLOW_TARGET_WORLD === "@workflow/world-postgres") {
      // The core runtime normally resolves custom worlds dynamically from cwd.
      // A Next standalone image has no package-manager workspace at cwd, so inject
      // the statically traced provider before any workflow route is served.
      const { createWorld } = await import("@workflow/world-postgres");
      const postgresWorld = createWorld();
      setWorld(postgresWorld);
      return postgresWorld;
    }

    return getWorld();
  });
}
