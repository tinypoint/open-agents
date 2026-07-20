type AppUrlEnvironment = Record<string, string | undefined>;

export function normalizeAppUrl(value?: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }

  const candidate =
    trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`;

  try {
    return new URL(candidate).origin;
  } catch {
    return null;
  }
}

export function resolveAppUrl(
  environment: AppUrlEnvironment = process.env,
): string | null {
  const candidates = [
    environment.APP_URL,
    environment.NEXT_PUBLIC_APP_URL,
    environment.VERCEL_ENV === "production"
      ? environment.VERCEL_PROJECT_PRODUCTION_URL
      : undefined,
    environment.VERCEL_ENV === "production"
      ? environment.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL
      : undefined,
    environment.VERCEL_URL,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeAppUrl(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}
