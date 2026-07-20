import { describe, expect, test } from "bun:test";
import { normalizeAppUrl, resolveAppUrl } from "./app-url";

describe("app URL resolution", () => {
  test("prefers the explicit server URL", () => {
    expect(
      resolveAppUrl({
        APP_URL: "https://agents.example.com/path",
        NEXT_PUBLIC_APP_URL: "https://public.example.com",
        VERCEL_URL: "preview.vercel.app",
      }),
    ).toBe("https://agents.example.com");
  });

  test("supports a host without a scheme", () => {
    expect(normalizeAppUrl("agents.example.com")).toBe(
      "https://agents.example.com",
    );
  });

  test("keeps Vercel URL compatibility", () => {
    expect(resolveAppUrl({ VERCEL_URL: "preview.vercel.app" })).toBe(
      "https://preview.vercel.app",
    );
  });

  test("rejects malformed URLs", () => {
    expect(normalizeAppUrl("https://[invalid")).toBeNull();
  });
});
