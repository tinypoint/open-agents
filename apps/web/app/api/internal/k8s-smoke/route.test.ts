import { beforeEach, describe, expect, mock, test } from "bun:test";

let runStatus = "running";
let lastStartIndex: number | undefined;

function workflowReadable(): ReadableStream<Uint8Array> & {
  getTailIndex(): Promise<number>;
} {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"index":0}\n'));
      controller.close();
    },
  });
  return Object.assign(stream, { getTailIndex: async () => 4 });
}

mock.module("workflow/api", () => ({
  start: async () => ({
    runId: "wrun_smoke",
    status: Promise.resolve(runStatus),
  }),
  getRun: (runId: string) => {
    if (runId === "missing") {
      throw new Error("not found");
    }
    return {
      status: Promise.resolve(runStatus),
      returnValue: Promise.resolve({ chunkCount: 5 }),
      getReadable: ({ startIndex }: { startIndex?: number } = {}) => {
        lastStartIndex = startIndex;
        return workflowReadable();
      },
    };
  },
}));

mock.module("@/app/workflows/k8s-smoke", () => ({
  runK8sSmokeWorkflow: async () => ({ chunkCount: 5 }),
}));

const routeModulePromise = import("./route");

function request(method: "GET" | "POST", query = "", token = "smoke-token") {
  return new Request(`http://localhost/api/internal/k8s-smoke${query}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
}

beforeEach(() => {
  process.env.K8S_SMOKE_TOKEN = "smoke-token";
  runStatus = "running";
  lastStartIndex = undefined;
});

describe("internal Kubernetes smoke route", () => {
  test("looks absent when disabled or unauthorized", async () => {
    const { POST } = await routeModulePromise;
    delete process.env.K8S_SMOKE_TOKEN;
    expect((await POST(request("POST"))).status).toBe(404);
    process.env.K8S_SMOKE_TOKEN = "smoke-token";
    expect((await POST(request("POST", "", "wrong"))).status).toBe(404);
  });

  test("starts a real workflow entrypoint", async () => {
    const { POST } = await routeModulePromise;
    const response = await POST(request("POST"));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      runId: "wrun_smoke",
      status: "running",
    });
  });

  test("reports completed status and result", async () => {
    runStatus = "completed";
    const { GET } = await routeModulePromise;
    const response = await GET(
      request("GET", "?action=status&runId=wrun_smoke"),
    );
    expect(await response.json()).toEqual({
      runId: "wrun_smoke",
      status: "completed",
      result: { chunkCount: 5 },
    });
  });

  test("resumes the durable stream at the requested index", async () => {
    const { GET } = await routeModulePromise;
    const response = await GET(
      request("GET", "?runId=wrun_smoke&startIndex=2"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-workflow-stream-tail-index")).toBe("4");
    expect(lastStartIndex).toBe(2);
    expect(await response.text()).toBe('{"index":0}\n');
  });

  test("rejects invalid stream indexes and hides missing runs", async () => {
    const { GET } = await routeModulePromise;
    expect(
      (await GET(request("GET", "?runId=wrun_smoke&startIndex=-1"))).status,
    ).toBe(400);
    expect((await GET(request("GET", "?runId=missing"))).status).toBe(404);
  });
});
