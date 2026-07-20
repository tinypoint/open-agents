import { writeFile } from "node:fs/promises";

const { SMOKE_BASE_URL, SMOKE_RUN_ID, SMOKE_TOKEN, SMOKE_OUTPUT_FILE } =
  process.env;
if (!(SMOKE_BASE_URL && SMOKE_RUN_ID && SMOKE_TOKEN && SMOKE_OUTPUT_FILE)) {
  throw new Error("Smoke client environment is incomplete");
}

const response = await fetch(
  `${SMOKE_BASE_URL}/api/internal/k8s-smoke?runId=${encodeURIComponent(SMOKE_RUN_ID)}&startIndex=0`,
  { headers: { authorization: `Bearer ${SMOKE_TOKEN}` } },
);
if (!response.ok || !response.body) {
  throw new Error(`Initial stream request failed with HTTP ${response.status}`);
}

const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffered = "";
while (true) {
  const { done, value } = await reader.read();
  if (done) {
    throw new Error("Workflow stream closed before its first chunk");
  }
  buffered += decoder.decode(value, { stream: true });
  const newlineIndex = buffered.indexOf("\n");
  if (newlineIndex >= 0) {
    const firstLine = buffered.slice(0, newlineIndex + 1);
    JSON.parse(firstLine);
    await writeFile(SMOKE_OUTPUT_FILE, firstLine, "utf8");
    await reader.cancel();
    break;
  }
}
