import { getRun, start } from "workflow/api";
import { runK8sSmokeWorkflow } from "@/app/workflows/k8s-smoke";
import { isInternalSmokeAuthorized } from "@/lib/internal-smoke-auth";

export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

function parseRunId(requestUrl: URL): string | null {
  const runId = requestUrl.searchParams.get("runId")?.trim();
  return runId || null;
}

function parseStartIndex(requestUrl: URL): number | undefined | null {
  const raw = requestUrl.searchParams.get("startIndex");
  if (raw === null) {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export async function POST(request: Request): Promise<Response> {
  if (!isInternalSmokeAuthorized(request)) {
    return notFound();
  }

  const run = await start(runK8sSmokeWorkflow);
  return Response.json(
    { runId: run.runId, status: await run.status },
    { status: 202 },
  );
}

export async function GET(request: Request): Promise<Response> {
  if (!isInternalSmokeAuthorized(request)) {
    return notFound();
  }

  const requestUrl = new URL(request.url);
  const runId = parseRunId(requestUrl);
  if (!runId) {
    return Response.json({ error: "runId is required" }, { status: 400 });
  }

  try {
    const run = getRun<{ chunkCount: number }>(runId);
    const status = await run.status;
    if (requestUrl.searchParams.get("action") === "status") {
      const result = status === "completed" ? await run.returnValue : undefined;
      return Response.json({ runId, status, ...(result ? { result } : {}) });
    }

    const startIndex = parseStartIndex(requestUrl);
    if (startIndex === null) {
      return Response.json(
        { error: "startIndex must be a non-negative safe integer" },
        { status: 400 },
      );
    }

    const readable = run.getReadable<Uint8Array>({ startIndex });
    const tailIndex = await readable.getTailIndex();
    return new Response(readable, {
      headers: {
        "cache-control": "no-store",
        "content-type": "application/x-ndjson",
        "x-workflow-run-id": runId,
        "x-workflow-run-status": status,
        "x-workflow-stream-tail-index": String(tailIndex),
      },
    });
  } catch {
    return notFound();
  }
}
