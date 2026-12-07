import * as net from 'node:net';

/**
 * Validates whether a single entry is a valid IPv4/IPv6 address or CIDR range.
 * Strips IPv4-mapped IPv6 prefix (::ffff:) before validating.
 */
export function isValidIpOrCidr(entry: string): boolean {
  if (typeof entry !== 'string') return false;
  const cleanEntry = entry.replace(/^::ffff:/, '').trim();
  if (!cleanEntry) return false;

  if (cleanEntry.includes('/')) {
    const parts = cleanEntry.split('/');
    if (parts.length !== 2) return false;
    const subnet = parts[0].trim();
    const prefixStr = parts[1].trim();
    if (!/^\d+$/.test(prefixStr)) return false;
    const prefix = Number(prefixStr);

    if (net.isIPv4(subnet)) {
      return prefix >= 0 && prefix <= 32;
    }
    if (net.isIPv6(subnet)) {
      return prefix >= 0 && prefix <= 128;
    }
    return false;
  }

  return net.isIPv4(cleanEntry) || net.isIPv6(cleanEntry);
}

/**
 * Checks if clientIp matches any allowed static IPs or CIDR subnets.
 * Uses Node.js native net.BlockList and ignores malformed entries safely.
 */
export function isIpAllowed(
  clientIp?: string | null,
  allowedIps: string[] = [],
): boolean {
  if (!clientIp || !allowedIps || !allowedIps.length) {
    return false;
  }

  const cleanIp = clientIp.replace(/^::ffff:/, '').trim();
  if (!net.isIPv4(cleanIp) && !net.isIPv6(cleanIp)) {
    return false;
  }

  const blockList = new net.BlockList();
  let hasValidRule = false;

  for (const entry of allowedIps) {
    if (typeof entry !== 'string') continue;
    const cleanEntry = entry.replace(/^::ffff:/, '').trim();
    if (!cleanEntry) continue;

    if (cleanEntry.includes('/')) {
      const parts = cleanEntry.split('/');
      if (parts.length !== 2) continue;
      const subnet = parts[0].trim();
      const prefixStr = parts[1].trim();
      if (!/^\d+$/.test(prefixStr)) continue;
      const prefix = Number(prefixStr);

      if (net.isIPv4(subnet) && prefix >= 0 && prefix <= 32) {
        blockList.addSubnet(subnet, prefix, 'ipv4');
        hasValidRule = true;
      } else if (net.isIPv6(subnet) && prefix >= 0 && prefix <= 128) {
        blockList.addSubnet(subnet, prefix, 'ipv6');
        hasValidRule = true;
      }
    } else {
      if (net.isIPv4(cleanEntry)) {
        blockList.addAddress(cleanEntry, 'ipv4');
        hasValidRule = true;
      } else if (net.isIPv6(cleanEntry)) {
        blockList.addAddress(cleanEntry, 'ipv6');
        hasValidRule = true;
      }
    }
  }

  if (!hasValidRule) {
    return false;
  }

  const clientIpType = net.isIPv6(cleanIp) ? 'ipv6' : 'ipv4';
  return blockList.check(cleanIp, clientIpType);
}
