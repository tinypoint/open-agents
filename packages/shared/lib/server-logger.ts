export type ServerLogLevel = "info" | "warn" | "error";

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|credential|password|private.?key|secret|token|api.?key|database.?url|postgres.?url|redis.?url)/i;
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 100;

function redactString(value: string): string {
  let sanitized = value
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)([^/@\s]+)@/gi, "$1[redacted]@")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(
      /([?&](?:access_?token|api_?key|password|secret|token)=)[^&#\s]*/gi,
      "$1[redacted]",
    );

  for (const [key, secret] of Object.entries(process.env)) {
    if (
      secret &&
      SENSITIVE_KEY_PATTERN.test(key) &&
      sanitized.includes(secret)
    ) {
      sanitized = sanitized.replaceAll(secret, "[redacted]");
    }
  }

  return sanitized;
}

function safeValue(
  value: unknown,
  key: string | undefined,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) {
    return "[redacted]";
  }
  if (value === null || value === undefined || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return String(value);
  }
  if (depth >= MAX_DEPTH) {
    return "[max-depth]";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: redactString(value.name),
      message: redactString(value.message),
      ...(value.cause !== undefined
        ? { cause: safeValue(value.cause, "cause", seen, depth + 1) }
        : {}),
    };
  }
  if (typeof value !== "object") {
    return String(value);
  }
  if (seen.has(value)) {
    return "[circular]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => safeValue(item, undefined, seen, depth + 1));
  }

  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [
      entryKey,
      safeValue(entryValue, entryKey, seen, depth + 1),
    ]),
  );
}

export function serverLog(
  level: ServerLogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const safeFields = safeValue(fields, undefined, new WeakSet(), 0) as Record<
    string,
    unknown
  >;
  const record = {
    ...safeFields,
    timestamp: new Date().toISOString(),
    level,
    event,
    service: process.env.SERVICE_NAME || "open-agents",
    podName: process.env.POD_NAME || undefined,
    podNamespace: process.env.POD_NAMESPACE || undefined,
    podUid: process.env.POD_UID || undefined,
    deploymentVersion: process.env.DEPLOYMENT_VERSION || "unknown",
  };
  const output = JSON.stringify(record);

  if (level === "error") {
    console.error(output);
  } else if (level === "warn") {
    console.warn(output);
  } else {
    console.log(output);
  }
}
