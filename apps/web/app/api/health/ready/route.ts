import { checkReadiness } from "@/lib/health/readiness";
import { logReadinessResult } from "@/lib/health/readiness-logging";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const result = await checkReadiness();
  logReadinessResult(result);

  return Response.json(
    {
      status: result.ready ? "ready" : "not_ready",
      checks: result.checks,
      ...(result.configurationErrors.length > 0
        ? { configurationErrors: result.configurationErrors }
        : {}),
    },
    { status: result.ready ? 200 : 503 },
  );
}
