import {
  extractClientIp,
  isIpAllowed,
  isValidIpOrCidr,
  normalizeClientIp,
  normalizeIpOrCidr,
  parseTrustedProxyConfig,
} from './ip-validation.util';

describe('ip-validation.util', () => {
  describe('normalizeClientIp', () => {
    it('normalizes IPv4, trims whitespace, and strips IPv4-mapped IPv6 prefixes case-insensitively', () => {
      expect(normalizeClientIp('192.168.1.10')).toBe('192.168.1.10');
      expect(normalizeClientIp('  ::ffff:192.168.1.10  ')).toBe('192.168.1.10');
      expect(normalizeClientIp('::FFFF:10.0.0.5')).toBe('10.0.0.5');
    });

    it('normalizes IPv6 addresses and strips bracketed ports', () => {
      expect(normalizeClientIp('::1')).toBe('::1');
      expect(normalizeClientIp('[::1]:54321')).toBe('::1');
      expect(normalizeClientIp('[2001:DB8::1]')).toBe('2001:db8::1');
      expect(normalizeClientIp('203.0.113.25:443')).toBe('203.0.113.25');
    });

    it('returns null for empty, malformed, or comma-separated inputs', () => {
      expect(normalizeClientIp(null)).toBeNull();
      expect(normalizeClientIp(undefined)).toBeNull();
      expect(normalizeClientIp('   ')).toBeNull();
      expect(normalizeClientIp('not-an-ip')).toBeNull();
      expect(normalizeClientIp('203.0.113.25:99999')).toBeNull();
      expect(normalizeClientIp('192.168.1.10, 10.0.0.1')).toBeNull();
    });
  });

  describe('extractClientIp', () => {
    it('extracts and normalizes request.ip without reading untrusted forwarding headers', () => {
      expect(extractClientIp({ ip: '::ffff:203.0.113.50' })).toBe(
        '203.0.113.50',
      );
      expect(
        extractClientIp({
          ip: undefined,
          socket: { remoteAddress: '::ffff:127.0.0.1' },
        }),
      ).toBe('127.0.0.1');
      expect(extractClientIp(null)).toBeNull();
    });
  });

  describe('normalizeIpOrCidr / isValidIpOrCidr / isIpAllowed', () => {
    it('validates and checks static IPs and CIDRs including IPv4-mapped forms', () => {
      expect(normalizeIpOrCidr(' ::ffff:192.168.1.0/24 ')).toBe(
        '192.168.1.0/24',
      );
      expect(isValidIpOrCidr('172.16.0.0/12')).toBe(true);
      expect(isValidIpOrCidr('10.0.0.1/33')).toBe(false);
      expect(isIpAllowed('::ffff:192.168.1.42', ['192.168.1.0/24'])).toBe(true);
      expect(isIpAllowed('198.51.100.10', ['192.168.1.0/24'])).toBe(false);
    });
  });

  describe('parseTrustedProxyConfig', () => {
    it('returns false when disabled or empty', () => {
      expect(parseTrustedProxyConfig(undefined, undefined)).toBe(false);
      expect(parseTrustedProxyConfig('0', '')).toBe(false);
      expect(parseTrustedProxyConfig('false', '')).toBe(false);
      expect(parseTrustedProxyConfig(false, '')).toBe(false);
      expect(parseTrustedProxyConfig(0, '')).toBe(false);
    });

    it('supports loopback and explicit trusted proxy IPs/CIDRs', () => {
      expect(parseTrustedProxyConfig('loopback', '')).toEqual(['loopback']);
      expect(
        parseTrustedProxyConfig('loopback', '10.0.0.5, 172.16.0.0/12'),
      ).toEqual(['loopback', '10.0.0.5', '172.16.0.0/12']);
      expect(
        parseTrustedProxyConfig(
          'loopback, ::ffff:192.168.10.2',
          '192.168.10.2, 2001:db8::/32',
        ),
      ).toEqual(['loopback', '192.168.10.2', '2001:db8::/32']);
      expect(parseTrustedProxyConfig('', '10.10.0.0/16')).toEqual([
        '10.10.0.0/16',
      ]);
    });

    it('rejects blind trust, hop counts, invalid entries, and contradictory config', () => {
      expect(() => parseTrustedProxyConfig('true')).toThrow();
      expect(() => parseTrustedProxyConfig(true)).toThrow();
      expect(() => parseTrustedProxyConfig('1')).toThrow();
      expect(() => parseTrustedProxyConfig(1)).toThrow();
      expect(() => parseTrustedProxyConfig('-1')).toThrow();
      expect(() => parseTrustedProxyConfig('all')).toThrow();
      expect(() => parseTrustedProxyConfig('10.0.0.1/99')).toThrow();
      expect(() => parseTrustedProxyConfig('loopback', 'not-an-ip')).toThrow();
      expect(() => parseTrustedProxyConfig('0', '10.0.0.5')).toThrow();
      expect(() => parseTrustedProxyConfig('false', '10.0.0.5')).toThrow();
    });
  });
});
