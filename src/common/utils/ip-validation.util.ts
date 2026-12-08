import * as net from 'node:net';

export type ExpressTrustProxySetting = false | string[];

export interface ClientIpRequestLike {
  ip?: string | null;
  socket?: {
    remoteAddress?: string | null;
  } | null;
}

const IPV4_WITH_PORT_REGEX = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/;
const BRACKETED_IPV6_REGEX = /^\[([^\]]+)\](?::(\d+))?$/;

function isValidPort(portStr: string): boolean {
  if (!/^\d+$/.test(portStr)) return false;
  const port = Number(portStr);
  return port >= 0 && port <= 65535;
}

function stripIpv4MappedPrefix(ip: string): string {
  if (/^::ffff:/i.test(ip)) {
    const mapped = ip.replace(/^::ffff:/i, '');
    if (net.isIPv4(mapped)) {
      return mapped;
    }
  }
  return ip;
}

/**
 * Normalizes a raw client IP address into canonical IPv4 or lowercase IPv6 form.
 * Strips whitespace, optional brackets/ports, and ::ffff: IPv4-mapped IPv6 prefixes.
 * Returns null if the input is empty or not a valid IPv4/IPv6 address.
 */
export function normalizeClientIp(rawIp?: string | null): string | null {
  if (typeof rawIp !== 'string') return null;

  let candidate = rawIp.trim();
  if (!candidate) return null;

  const bracketMatch = BRACKETED_IPV6_REGEX.exec(candidate);
  if (bracketMatch) {
    const [, innerIp, portStr] = bracketMatch;
    if (portStr !== undefined && !isValidPort(portStr)) {
      return null;
    }
    candidate = innerIp.trim();
  } else {
    const ipv4PortMatch = IPV4_WITH_PORT_REGEX.exec(candidate);
    if (ipv4PortMatch) {
      const [, ipv4, portStr] = ipv4PortMatch;
      if (!isValidPort(portStr)) {
        return null;
      }
      candidate = ipv4;
    }
  }

  candidate = stripIpv4MappedPrefix(candidate);

  if (net.isIPv4(candidate)) {
    return candidate;
  }
  if (net.isIPv6(candidate)) {
    return candidate.toLowerCase();
  }
  return null;
}

/**
 * Extracts and normalizes the client IP resolved by Express (respecting Express 'trust proxy')
 * with a fallback to the underlying socket remoteAddress.
 */
export function extractClientIp(
  request?: ClientIpRequestLike | null,
): string | null {
  return normalizeClientIp(
    request?.ip ?? request?.socket?.remoteAddress ?? null,
  );
}

/**
 * Normalizes a static IP address or CIDR subnet string.
 * Returns null if the entry is malformed.
 */
export function normalizeIpOrCidr(entry?: string | null): string | null {
  if (typeof entry !== 'string') return null;
  const cleanEntry = entry.trim();
  if (!cleanEntry) return null;

  if (cleanEntry.includes('/')) {
    const parts = cleanEntry.split('/');
    if (parts.length !== 2) return null;

    const subnet = normalizeClientIp(parts[0]);
    const prefixStr = parts[1].trim();
    if (!subnet || !/^\d+$/.test(prefixStr)) return null;

    const prefix = Number(prefixStr);
    if (net.isIPv4(subnet) && prefix >= 0 && prefix <= 32) {
      return `${subnet}/${prefix}`;
    }
    if (net.isIPv6(subnet) && prefix >= 0 && prefix <= 128) {
      return `${subnet}/${prefix}`;
    }
    return null;
  }

  return normalizeClientIp(cleanEntry);
}

/**
 * Validates whether a single entry is a valid IPv4/IPv6 address or CIDR range.
 * Strips IPv4-mapped IPv6 prefix (::ffff:) before validating.
 */
export function isValidIpOrCidr(entry: string): boolean {
  return normalizeIpOrCidr(entry) !== null;
}

/**
 * Checks if clientIp matches any allowed static IPs or CIDR subnets.
 * Uses Node.js native net.BlockList and ignores malformed entries safely.
 */
export function isIpAllowed(
  clientIp?: string | null,
  allowedIps: string[] = [],
): boolean {
  const cleanIp = normalizeClientIp(clientIp);
  if (!cleanIp || !allowedIps || !allowedIps.length) {
    return false;
  }

  const blockList = new net.BlockList();
  let hasValidRule = false;

  for (const entry of allowedIps) {
    const normalized = normalizeIpOrCidr(entry);
    if (!normalized) continue;

    if (normalized.includes('/')) {
      const [subnet, prefixStr] = normalized.split('/');
      const prefix = Number(prefixStr);
      if (net.isIPv4(subnet)) {
        blockList.addSubnet(subnet, prefix, 'ipv4');
        hasValidRule = true;
      } else if (net.isIPv6(subnet)) {
        blockList.addSubnet(subnet, prefix, 'ipv6');
        hasValidRule = true;
      }
    } else if (net.isIPv4(normalized)) {
      blockList.addAddress(normalized, 'ipv4');
      hasValidRule = true;
    } else if (net.isIPv6(normalized)) {
      blockList.addAddress(normalized, 'ipv6');
      hasValidRule = true;
    }
  }

  if (!hasValidRule) {
    return false;
  }

  const clientIpType = net.isIPv6(cleanIp) ? 'ipv6' : 'ipv4';
  return blockList.check(cleanIp, clientIpType);
}

function parseTrustedProxyIpList(raw: unknown): string[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (typeof raw !== 'string') {
    throw new Error(
      'TRUSTED_PROXY_IPS must be a comma-separated list of IP addresses or CIDR ranges.',
    );
  }

  const entries: string[] = [];
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;

    const normalized = normalizeIpOrCidr(token);
    if (!normalized) {
      throw new Error(
        `Invalid TRUSTED_PROXY_IPS entry "${token}". Expected a valid IP address or CIDR range.`,
      );
    }
    entries.push(normalized);
  }

  return entries;
}

/**
 * Parses and validates strict Express trusted-proxy configuration.
 * Supports disabled ("false"/"0"), "loopback", and explicit IP/CIDR entries.
 * Disallows blind trust ("true") and numeric hop counts (e.g. 1, 2).
 */
export function parseTrustedProxyConfig(
  trustProxyRaw?: unknown,
  trustedProxyIpsRaw?: unknown,
): ExpressTrustProxySetting {
  const extraTrustedIps = parseTrustedProxyIpList(trustedProxyIpsRaw);

  let explicitlyDisabled = false;
  const primaryEntries: string[] = [];

  if (typeof trustProxyRaw === 'boolean') {
    if (trustProxyRaw) {
      throw new Error(
        'TRUST_PROXY=true is not allowed because it trusts all proxies. Use "false", "loopback", or explicit IPs/CIDRs.',
      );
    }
    explicitlyDisabled = true;
  } else if (typeof trustProxyRaw === 'number') {
    if (trustProxyRaw === 0) {
      explicitlyDisabled = true;
    } else {
      throw new Error(
        'Numeric TRUST_PROXY hop counts are not allowed. Use "false", "0", "loopback", or explicit IPs/CIDRs.',
      );
    }
  } else if (typeof trustProxyRaw === 'string') {
    const trimmed = trustProxyRaw.trim();
    if (trimmed !== '') {
      const lower = trimmed.toLowerCase();
      if (lower === 'false' || lower === '0') {
        explicitlyDisabled = true;
      } else if (lower === 'true') {
        throw new Error(
          'TRUST_PROXY=true is not allowed because it trusts all proxies. Use "false", "loopback", or explicit IPs/CIDRs.',
        );
      } else if (/^-?\d+$/.test(trimmed)) {
        throw new Error(
          'Numeric TRUST_PROXY hop counts are not allowed. Use "false", "0", "loopback", or explicit IPs/CIDRs.',
        );
      } else {
        for (const part of trimmed.split(',')) {
          const token = part.trim();
          if (!token) continue;

          if (token.toLowerCase() === 'loopback') {
            primaryEntries.push('loopback');
            continue;
          }

          const normalized = normalizeIpOrCidr(token);
          if (!normalized) {
            throw new Error(
              `Invalid TRUST_PROXY entry "${token}". Expected "loopback" or a valid IP/CIDR.`,
            );
          }
          primaryEntries.push(normalized);
        }
      }
    }
  } else if (trustProxyRaw !== undefined && trustProxyRaw !== null) {
    throw new Error('Invalid TRUST_PROXY configuration value.');
  }

  if (explicitlyDisabled) {
    if (extraTrustedIps.length > 0) {
      throw new Error(
        'TRUSTED_PROXY_IPS cannot be set when TRUST_PROXY is disabled.',
      );
    }
    return false;
  }

  const combined = Array.from(new Set([...primaryEntries, ...extraTrustedIps]));
  return combined.length > 0 ? combined : false;
}
