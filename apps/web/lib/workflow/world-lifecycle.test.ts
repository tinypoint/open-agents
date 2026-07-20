import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  ensureWorkflowWorldStarted,
  resetWorkflowWorldLifecycleForTesting,
  shutdownWorkflowWorld,
} from "./world-lifecycle";

class FakeSignalTarget {
  private readonly listeners = new Map<string, Set<() => void>>();

  on(signal: "SIGTERM" | "SIGINT", listener: () => void): void {
    const listeners = this.listeners.get(signal) ?? new Set();
    listeners.add(listener);
    this.listeners.set(signal, listeners);
  }

  off(signal: "SIGTERM" | "SIGINT", listener: () => void): void {
    this.listeners.get(signal)?.delete(listener);
  }

  emit(signal: "SIGTERM" | "SIGINT"): void {
    for (const listener of this.listeners.get(signal) ?? []) {
      listener();
    }
  }

  listenerCount(signal: "SIGTERM" | "SIGINT"): number {
    return this.listeners.get(signal)?.size ?? 0;
  }
}

afterEach(() => {
  resetWorkflowWorldLifecycleForTesting();
});

describe("Workflow World lifecycle", () => {
  test("starts once and does not register duplicate signal handlers", async () => {
    const signals = new FakeSignalTarget();
    const start = mock(async () => undefined);
    const close = mock(async () => undefined);
    const world = { start, close };
    const createWorld = mock(async () => world);

    const [first, second] = await Promise.all([
      ensureWorkflowWorldStarted(createWorld, signals),
      ensureWorkflowWorldStarted(createWorld, signals),
    ]);

    expect(first).toBe(world);
    expect(second).toBe(world);
    expect(createWorld).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount("SIGTERM")).toBe(1);
    expect(signals.listenerCount("SIGINT")).toBe(1);
  });

  test("closes at most once across signals and explicit shutdown", async () => {
    const signals = new FakeSignalTarget();
    const close = mock(async () => undefined);

    await ensureWorkflowWorldStarted(
      async () => ({ start: async () => undefined, close }),
      signals,
    );

    signals.emit("SIGTERM");
    signals.emit("SIGINT");
    await shutdownWorkflowWorld();
    await shutdownWorkflowWorld();

    expect(close).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  test("supports worlds without a close hook", async () => {
    const signals = new FakeSignalTarget();
    const start = mock(async () => undefined);

    await ensureWorkflowWorldStarted(async () => ({ start }), signals);
    await shutdownWorkflowWorld();

    expect(start).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  test("closes failed starts and allows a clean retry", async () => {
    const signals = new FakeSignalTarget();
    const startError = new Error("worker startup failed");
    const failedClose = mock(async () => undefined);

    await expect(
      ensureWorkflowWorldStarted(
        async () => ({
          start: async () => {
            throw startError;
          },
          close: failedClose,
        }),
        signals,
      ),
    ).rejects.toBe(startError);

    expect(failedClose).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(signals.listenerCount("SIGINT")).toBe(0);

    const retryStart = mock(async () => undefined);
    const retryWorld = { start: retryStart };
    const result = await ensureWorkflowWorldStarted(
      async () => retryWorld,
      signals,
    );

    expect(result).toBe(retryWorld);
    expect(retryStart).toHaveBeenCalledTimes(1);
  });
});
