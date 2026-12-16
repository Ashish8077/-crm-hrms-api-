const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Returns true if the given hostname points to a local loopback host.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    LOOPBACK_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')
  );
}

/**
 * Parses and normalizes an HTTP/HTTPS frontend base URL (stripping trailing slashes).
 * Returns null when unset, blank, invalid, containing credentials/query/fragment,
 * or using a non-HTTP/HTTPS protocol.
 */
export function normalizeFrontendBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (!parsed.hostname || parsed.origin === 'null') {
    return null;
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return null;
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    return null;
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Returns true when rawUrl parses as a valid HTTP/HTTPS URL targeting localhost/loopback.
 */
export function isLoopbackFrontendUrl(rawUrl: string): boolean {
  const normalized = normalizeFrontendBaseUrl(rawUrl);
  if (!normalized) {
    return false;
  }

  try {
    return isLoopbackHostname(new URL(normalized).hostname);
  } catch {
    return false;
  }
}
