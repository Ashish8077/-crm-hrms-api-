export interface CorsOriginConfig {
  primaryOrigin: string;
  allowedOrigins: string[];
}

/**
 * Validates and normalizes a single exact HTTP/HTTPS origin.
 * Rejects wildcards, paths (including trailing slashes), credentials,
 * query strings, fragments, malformed URLs, and non-HTTP/HTTPS protocols.
 */
export function parseExactHttpOrigin(
  raw: string,
  fieldName = 'Origin',
): string {
  if (typeof raw !== 'string') {
    throw new Error(`${fieldName} must be a valid HTTP or HTTPS origin.`);
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must not be empty.`);
  }

  if (trimmed.includes('*')) {
    throw new Error(
      `${fieldName} must not contain wildcard characters ("${trimmed}").`,
    );
  }

  if (trimmed.endsWith('/')) {
    throw new Error(
      `${fieldName} must not include a path or trailing slash ("${trimmed}").`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `${fieldName} contains a malformed URL ("${trimmed}"). Expected an exact HTTP/HTTPS origin.`,
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `${fieldName} must use http or https protocol ("${trimmed}").`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(
      `${fieldName} must not include embedded credentials ("${trimmed}").`,
    );
  }

  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(
      `${fieldName} must not include a path, query string, or fragment ("${trimmed}").`,
    );
  }

  if (!parsed.hostname || parsed.origin === 'null') {
    throw new Error(`${fieldName} must be a valid HTTP/HTTPS origin.`);
  }

  return parsed.origin;
}

/**
 * Parses and deduplicates a comma-separated list of exact HTTP/HTTPS origins.
 */
export function parseExactOriginList(
  raw: unknown,
  options: { allowEmpty?: boolean; fieldName?: string } = {},
): string[] {
  const { allowEmpty = false, fieldName = 'Origin list' } = options;

  if (raw === undefined || raw === null) {
    if (allowEmpty) return [];
    throw new Error(`${fieldName} is required.`);
  }

  if (typeof raw !== 'string') {
    throw new Error(`${fieldName} must be a string of HTTP/HTTPS origins.`);
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowEmpty) return [];
    throw new Error(
      `${fieldName} must contain at least one HTTP/HTTPS origin.`,
    );
  }

  const segments = trimmed.split(',');
  const origins: string[] = [];

  for (const segment of segments) {
    const candidate = segment.trim();
    if (!candidate) {
      throw new Error(
        `${fieldName} contains an empty origin entry ("${trimmed}").`,
      );
    }
    origins.push(parseExactHttpOrigin(candidate, fieldName));
  }

  return Array.from(new Set(origins));
}

/**
 * Resolves primary CORS origin and full runtime origin allowlist.
 * CORS_DEV_ORIGINS entries are only included when NODE_ENV === 'development'
 * and are ignored in production and test environments.
 */
export function resolveCorsOriginConfig(options: {
  nodeEnv?: string;
  corsOriginRaw?: unknown;
  corsDevOriginsRaw?: unknown;
}): CorsOriginConfig {
  const primaryOrigins = parseExactOriginList(options.corsOriginRaw, {
    allowEmpty: false,
    fieldName: 'CORS_ORIGIN',
  });

  const devOrigins = parseExactOriginList(options.corsDevOriginsRaw, {
    allowEmpty: true,
    fieldName: 'CORS_DEV_ORIGINS',
  });

  const includeDevOrigins = options.nodeEnv === 'development';
  const allowedOrigins = includeDevOrigins
    ? Array.from(new Set([...primaryOrigins, ...devOrigins]))
    : primaryOrigins;

  return {
    primaryOrigin: primaryOrigins[0],
    allowedOrigins,
  };
}
