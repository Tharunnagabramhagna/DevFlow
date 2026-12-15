const SERVICE_UNAVAILABLE_MESSAGE =
  'Authentication service is temporarily unavailable. Please try again shortly.';

const TECHNICAL_ERROR_PATTERNS = [
  /invalid\s+[`'"]?this\.prisma/i,
  /\bprisma\./i,
  /\bP\d{4}\b/,
  /[A-Za-z]:\\/,
  /\/(?:backend|frontend|src|node_modules)\//i,
  /column\s+[`'"]?[a-z0-9_.]+[`'"]?\s+does not exist/i,
  /\bat\s+\S+\s+\(/,
];

/**
 * Ensures URL `?error=` messages shown on login/signup never expose raw Prisma
 * diagnostics, local source paths, or stack traces.
 */
export function sanitizeAuthUrlError(rawError: string | null | undefined): string | null {
  if (!rawError) return null;
  const trimmed = rawError.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) return null;

  if (trimmed === 'service_unavailable') {
    return SERVICE_UNAVAILABLE_MESSAGE;
  }
  if (trimmed === 'oauth_failed') {
    return 'Sign-in could not be completed. Please try again.';
  }

  if (trimmed.length > 240 || TECHNICAL_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return SERVICE_UNAVAILABLE_MESSAGE;
  }

  return trimmed;
}
