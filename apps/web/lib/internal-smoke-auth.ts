import { createHash, timingSafeEqual } from "node:crypto";

const BEARER_PREFIX = "Bearer ";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Authorizes the Kubernetes failover smoke endpoint without exposing whether
 * the endpoint or token exists. Hashing first keeps the timing-safe comparison
 * valid even when the supplied and configured tokens have different lengths.
 */
export function isInternalSmokeAuthorized(request: Request): boolean {
  const expectedToken = process.env.K8S_SMOKE_TOKEN;
  if (!expectedToken) {
    return false;
  }

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith(BEARER_PREFIX)) {
    return false;
  }

  const suppliedToken = authorization.slice(BEARER_PREFIX.length);
  if (!suppliedToken) {
    return false;
  }

  return timingSafeEqual(digest(suppliedToken), digest(expectedToken));
}
