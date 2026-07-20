import { serverLog } from "@open-agents/shared/lib/server-logger";

interface WorkflowWorld {
  start?: () => Promise<void>;
  close?: () => Promise<void>;
}

interface SignalTarget {
  on(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  off(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}

interface WorkflowWorldLifecycleState {
  world: WorkflowWorld;
  signalTarget: SignalTarget;
  startPromise: Promise<WorkflowWorld>;
  closePromise?: Promise<void>;
  signalHandler?: () => void;
}

const lifecycleSymbol = Symbol.for("@open-agents/workflow-world-lifecycle");
const globalState = globalThis as Record<PropertyKey, unknown>;

function getLifecycleState():
  | WorkflowWorldLifecycleState
  | Promise<WorkflowWorldLifecycleState>
  | undefined {
  return globalState[lifecycleSymbol] as
    | WorkflowWorldLifecycleState
    | Promise<WorkflowWorldLifecycleState>
    | undefined;
}

function isLifecycleState(
  value: WorkflowWorldLifecycleState | Promise<WorkflowWorldLifecycleState>,
): value is WorkflowWorldLifecycleState {
  return "world" in value;
}

function removeSignalHandlers(state: WorkflowWorldLifecycleState): void {
  if (!state.signalHandler) {
    return;
  }

  state.signalTarget.off("SIGTERM", state.signalHandler);
  state.signalTarget.off("SIGINT", state.signalHandler);
  state.signalHandler = undefined;
}

function closeOnce(state: WorkflowWorldLifecycleState): Promise<void> {
  if (!state.closePromise) {
    state.closePromise = (async () => {
      removeSignalHandlers(state);
      serverLog("info", "workflow.world.close");
      try {
        await state.world.close?.();
        serverLog("info", "workflow.world.closed");
      } catch (error) {
        serverLog("error", "workflow.world.close_failed", { error });
        throw error;
      }
    })();
  }

  return state.closePromise;
}

export async function ensureWorkflowWorldStarted(
  createWorld: () => Promise<WorkflowWorld>,
  signalTarget: SignalTarget = process,
): Promise<WorkflowWorld> {
  const existingState = getLifecycleState();
  if (existingState) {
    const state = isLifecycleState(existingState)
      ? existingState
      : await existingState;
    return state.startPromise;
  }

  serverLog("info", "workflow.world.start");

  const initialization = (async (): Promise<WorkflowWorldLifecycleState> => {
    const world = await createWorld();
    const state: WorkflowWorldLifecycleState = {
      world,
      signalTarget,
      startPromise: Promise.resolve(world),
    };

    if (world.close) {
      state.signalHandler = () => {
        void closeOnce(state).catch(() => undefined);
      };
      signalTarget.on("SIGTERM", state.signalHandler);
      signalTarget.on("SIGINT", state.signalHandler);
    }

    state.startPromise = (async () => {
      await world.start?.();
      serverLog("info", "workflow.world.started");
      return world;
    })();
    globalState[lifecycleSymbol] = state;
    return state;
  })();
  globalState[lifecycleSymbol] = initialization;

  try {
    const state = await initialization;
    return await state.startPromise;
  } catch (error) {
    serverLog("error", "workflow.world.start_failed", { error });
    const state = getLifecycleState();
    if (state && isLifecycleState(state)) {
      await closeOnce(state).catch(() => undefined);
    }
    delete globalState[lifecycleSymbol];
    throw error;
  }
}

export async function shutdownWorkflowWorld(): Promise<void> {
  const current = getLifecycleState();
  if (current) {
    const state = isLifecycleState(current) ? current : await current;
    await closeOnce(state);
  }
}

export function resetWorkflowWorldLifecycleForTesting(): void {
  const state = getLifecycleState();
  if (state && isLifecycleState(state)) {
    removeSignalHandlers(state);
    delete globalState[lifecycleSymbol];
  }
}
