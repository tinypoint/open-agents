import { getWritable, sleep } from "workflow";

export const K8S_SMOKE_CHUNK_COUNT = 5;
export const K8S_SMOKE_DELAY_MS = 10_000;

type SmokeChunk = {
  index: number;
  value: string;
};

async function emitChunk(
  writable: WritableStream<Uint8Array>,
  chunk: SmokeChunk,
): Promise<void> {
  "use step";

  const writer = writable.getWriter();
  try {
    await writer.write(new TextEncoder().encode(`${JSON.stringify(chunk)}\n`));
  } finally {
    writer.releaseLock();
  }
}

async function closeSmokeStream(
  writable: WritableStream<Uint8Array>,
): Promise<void> {
  "use step";
  await writable.close();
}

/**
 * Deterministic, dependency-free workload for proving that a Workflow run can
 * continue on another Kubernetes Pod and that its stream can resume by index.
 */
export async function runK8sSmokeWorkflow(): Promise<{ chunkCount: number }> {
  "use workflow";

  const writable = getWritable<Uint8Array>();
  for (let index = 0; index < K8S_SMOKE_CHUNK_COUNT; index += 1) {
    await emitChunk(writable, { index, value: `durable-chunk-${index}` });
    if (index < K8S_SMOKE_CHUNK_COUNT - 1) {
      await sleep(K8S_SMOKE_DELAY_MS);
    }
  }
  await closeSmokeStream(writable);

  return { chunkCount: K8S_SMOKE_CHUNK_COUNT };
}
