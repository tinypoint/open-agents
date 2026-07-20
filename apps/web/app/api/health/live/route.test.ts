import { describe, expect, test } from "bun:test";
import { GET } from "./route";

describe("GET /api/health/live", () => {
  test("reports a live process", async () => {
    const response = GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});
