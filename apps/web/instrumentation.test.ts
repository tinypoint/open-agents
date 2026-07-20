import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { resetWorkflowWorldLifecycleForTesting } from "@/lib/workflow/world-lifecycle";

const originalTargetWorld = process.env.WORKFLOW_TARGET_WORLD;
let setWorldCalls: unknown[] = [];
let startCalls = 0;
const postgresWorld = {
  start: async () => {
    startCalls += 1;
  },
};
const localWorld = {
  start: async () => {
    startCalls += 1;
  },
};

mock.module("@workflow/world-postgres", () => ({
  createWorld: () => postgresWorld,
}));

mock.module("workflow/runtime", () => ({
  getWorld: async () =>
    (setWorldCalls.at(-1) as typeof postgresWorld | undefined) ?? localWorld,
  setWorld: (world: unknown) => {
    setWorldCalls.push(world);
  },
}));

const { register, shouldStartWorkflowWorld } =
  await import("./instrumentation");

describe("workflow server instrumentation", () => {
  beforeEach(() => {
    setWorldCalls = [];
    startCalls = 0;
    delete process.env.WORKFLOW_TARGET_WORLD;
  });

  afterEach(() => {
    resetWorkflowWorldLifecycleForTesting();
    if (originalTargetWorld === undefined) {
      delete process.env.WORKFLOW_TARGET_WORLD;
    } else {
      process.env.WORKFLOW_TARGET_WORLD = originalTargetWorld;
    }
  });

  test("starts the worker in the Node runtime", async () => {
    expect(shouldStartWorkflowWorld("nodejs")).toBe(true);
    expect(shouldStartWorkflowWorld(undefined)).toBe(true);

    await register();

    expect(setWorldCalls).toEqual([]);
    expect(startCalls).toBe(1);
  });

  test("injects and starts PostgreSQL World", async () => {
    process.env.WORKFLOW_TARGET_WORLD = "@workflow/world-postgres";

    await register();

    expect(setWorldCalls).toEqual([postgresWorld]);
    expect(startCalls).toBe(1);
  });

  test("never starts a database worker in the Edge runtime", () => {
    expect(shouldStartWorkflowWorld("edge")).toBe(false);
  });
});
