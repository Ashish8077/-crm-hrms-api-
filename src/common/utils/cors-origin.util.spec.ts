import {
  parseExactHttpOrigin,
  parseExactOriginList,
  resolveCorsOriginConfig,
} from './cors-origin.util';

describe('cors-origin.util', () => {
  describe('parseExactHttpOrigin', () => {
    it('accepts exact HTTP/HTTPS origins and canonicalizes scheme/host casing', () => {
      expect(parseExactHttpOrigin('http://localhost:3001')).toBe(
        'http://localhost:3001',
      );
      expect(parseExactHttpOrigin('  http://192.168.1.5:3001  ')).toBe(
        'http://192.168.1.5:3001',
      );
      expect(parseExactHttpOrigin('HTTPS://APP.Company.COM')).toBe(
        'https://app.company.com',
      );
    });

    it('rejects wildcards, paths, trailing slashes, queries, fragments, credentials, malformed URLs, and unsupported protocols', () => {
      expect(() => parseExactHttpOrigin('*')).toThrow();
      expect(() => parseExactHttpOrigin('https://*.example.com')).toThrow();
      expect(() => parseExactHttpOrigin('http://localhost:3001/')).toThrow();
      expect(() => parseExactHttpOrigin('http://localhost:3001/app')).toThrow();
      expect(() =>
        parseExactHttpOrigin('http://localhost:3001?foo=bar'),
      ).toThrow();
      expect(() => parseExactHttpOrigin('http://localhost:3001#top')).toThrow();
      expect(() =>
        parseExactHttpOrigin('http://user:pass@localhost:3001'),
      ).toThrow();
      expect(() => parseExactHttpOrigin('ws://localhost:3001')).toThrow();
      expect(() => parseExactHttpOrigin('ftp://localhost:3001')).toThrow();
      expect(() => parseExactHttpOrigin('javascript:alert(1)')).toThrow();
      expect(() => parseExactHttpOrigin('not-a-url')).toThrow();
      expect(() => parseExactHttpOrigin('')).toThrow();
    });
  });

  describe('parseExactOriginList', () => {
    it('parses and deduplicates multiple exact origins', () => {
      expect(
        parseExactOriginList(
          'http://localhost:3001, http://192.168.1.5:3001, http://localhost:3001',
        ),
      ).toEqual(['http://localhost:3001', 'http://192.168.1.5:3001']);
    });

    it('rejects trailing or empty comma segments', () => {
      expect(() =>
        parseExactOriginList('http://localhost:3001,,http://192.168.1.5:3001'),
      ).toThrow();
      expect(() => parseExactOriginList('http://localhost:3001,')).toThrow();
    });
  });

  describe('resolveCorsOriginConfig', () => {
    it('includes CORS_DEV_ORIGINS only in development and preserves primaryOrigin', () => {
      const devResult = resolveCorsOriginConfig({
        nodeEnv: 'development',
        corsOriginRaw: 'http://localhost:3001',
        corsDevOriginsRaw: 'http://192.168.1.5:3001, https://dev.local:3001',
      });

      expect(devResult).toEqual({
        primaryOrigin: 'http://localhost:3001',
        allowedOrigins: [
          'http://localhost:3001',
          'http://192.168.1.5:3001',
          'https://dev.local:3001',
        ],
      });
    });

    it('ignores CORS_DEV_ORIGINS in production and test environments', () => {
      const prodResult = resolveCorsOriginConfig({
        nodeEnv: 'production',
        corsOriginRaw: 'https://app.company.com',
        corsDevOriginsRaw: 'http://192.168.1.5:3001',
      });

      expect(prodResult).toEqual({
        primaryOrigin: 'https://app.company.com',
        allowedOrigins: ['https://app.company.com'],
      });

      const testResult = resolveCorsOriginConfig({
        nodeEnv: 'test',
        corsOriginRaw: 'http://localhost:3000',
        corsDevOriginsRaw: 'http://192.168.1.5:3001',
      });

      expect(testResult).toEqual({
        primaryOrigin: 'http://localhost:3000',
        allowedOrigins: ['http://localhost:3000'],
      });
    });
  });
});
