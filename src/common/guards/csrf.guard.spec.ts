import {
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpStatus,
  INestApplication,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import request from 'supertest';
import { App } from 'supertest/types';
import configuration from '../../config/configuration';
import { CsrfGuard } from './csrf.guard';
import { SkipCsrfForVerifiedWebhook } from '../decorators/public.decorator';

@Controller('test-csrf')
@UseGuards(CsrfGuard)
class TestCsrfController {
  @Get()
  getOk() {
    return { ok: true };
  }

  @Post()
  postOk() {
    return { ok: true };
  }
}

describe('CsrfGuard & CORS Origin Allowlist', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  const createContext = (
    method: string,
    headers: Record<string, string | undefined>,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          headers,
        }),
      }),
    }) as unknown as ExecutionContext;

  const createHttpApp = async (envOverrides: Record<string, string>) => {
    process.env = {
      ...origEnv,
      ...envOverrides,
    };

    const loadedConfig = configuration();
    const configService = new ConfigService(loadedConfig);

    const moduleRef = await Test.createTestingModule({
      controllers: [TestCsrfController],
      providers: [
        { provide: ConfigService, useValue: configService },
        CsrfGuard,
      ],
    }).compile();

    const app: INestApplication<App> = moduleRef.createNestApplication();
    app.enableCors({
      origin: configService.getOrThrow<string[]>('app.corsAllowedOrigins'),
      credentials: true,
    });
    await app.init();

    return app;
  };

  describe('Unit tests', () => {
    it('allows safe methods without Origin or Referer', () => {
      const guard = new CsrfGuard(
        new ConfigService({
          app: {
            corsOrigin: 'http://localhost:3001',
            corsAllowedOrigins: ['http://localhost:3001'],
          },
        }),
      );

      expect(guard.canActivate(createContext('GET', {}))).toBe(true);
      expect(guard.canActivate(createContext('HEAD', {}))).toBe(true);
      expect(guard.canActivate(createContext('OPTIONS', {}))).toBe(true);
    });

    it('rejects missing, unknown, malformed, wildcard, path, and protocol-mismatched origins with ForbiddenException', () => {
      const guard = new CsrfGuard(
        new ConfigService({
          app: {
            corsOrigin: 'http://localhost:3001',
            corsAllowedOrigins: [
              'http://localhost:3001',
              'http://192.168.1.5:3001',
            ],
          },
        }),
      );

      for (const badOrigin of [
        undefined,
        '',
        'null',
        '*',
        'not-a-url',
        'http://evil.example.com',
        'http://localhost:3001.evil.com',
        'https://localhost:3001',
        'http://localhost:3001/login',
        'ws://localhost:3001',
      ]) {
        expect(() =>
          guard.canActivate(
            createContext('POST', {
              ...(badOrigin !== undefined ? { origin: badOrigin } : {}),
            }),
          ),
        ).toThrow(ForbiddenException);
      }
    });

    it('allows exact Referer origin fallback when Origin header is omitted', () => {
      const guard = new CsrfGuard(
        new ConfigService({
          app: {
            corsOrigin: 'http://localhost:3001',
            corsAllowedOrigins: [
              'http://localhost:3001',
              'http://192.168.1.5:3001',
            ],
          },
        }),
      );

      expect(
        guard.canActivate(
          createContext('POST', {
            referer: 'http://192.168.1.5:3001/attendance',
          }),
        ),
      ).toBe(true);

      expect(() =>
        guard.canActivate(
          createContext('POST', {
            referer: 'http://attacker.local/attendance',
          }),
        ),
      ).toThrow(ForbiddenException);
    });
  });

  describe('HTTP CORS + CsrfGuard integration', () => {
    it('allows localhost and 192.168.1.5 origins in development and rejects unknown/malformed origins with 403', async () => {
      const app = await createHttpApp({
        NODE_ENV: 'development',
        CORS_ORIGIN: 'http://localhost:3001',
        CORS_DEV_ORIGINS: 'http://192.168.1.5:3001',
      });

      try {
        // localhost allowed (CORS + CSRF)
        const localhostRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'http://localhost:3001')
          .expect(HttpStatus.CREATED);
        expect(localhostRes.headers['access-control-allow-origin']).toBe(
          'http://localhost:3001',
        );
        expect(localhostRes.headers['access-control-allow-credentials']).toBe(
          'true',
        );

        // 192.168.1.5 allowed in development (CORS + CSRF)
        const lanRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'http://192.168.1.5:3001')
          .expect(HttpStatus.CREATED);
        expect(lanRes.headers['access-control-allow-origin']).toBe(
          'http://192.168.1.5:3001',
        );
        expect(lanRes.headers['access-control-allow-credentials']).toBe('true');

        // Unknown origin rejected with 403 and no ACAO header
        const unknownRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'http://evil.example.com')
          .expect(HttpStatus.FORBIDDEN);
        expect(
          unknownRes.headers['access-control-allow-origin'],
        ).toBeUndefined();

        // Malformed origin rejected with 403 and no ACAO header
        const malformedRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'http://localhost:3001/malicious-path')
          .expect(HttpStatus.FORBIDDEN);
        expect(
          malformedRes.headers['access-control-allow-origin'],
        ).toBeUndefined();
      } finally {
        await app.close();
      }
    });

    it('rejects LAN development origin in production even if CORS_DEV_ORIGINS is present', async () => {
      const app = await createHttpApp({
        NODE_ENV: 'production',
        CORS_ORIGIN: 'https://app.company.com',
        CORS_DEV_ORIGINS: 'http://192.168.1.5:3001',
      });

      try {
        // Production primary origin allowed
        const prodRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'https://app.company.com')
          .expect(HttpStatus.CREATED);
        expect(prodRes.headers['access-control-allow-origin']).toBe(
          'https://app.company.com',
        );

        // LAN development origin rejected with 403 in production and no ACAO header
        const lanInProdRes = await request(app.getHttpServer())
          .post('/test-csrf')
          .set('Origin', 'http://192.168.1.5:3001')
          .expect(HttpStatus.FORBIDDEN);
        expect(
          lanInProdRes.headers['access-control-allow-origin'],
        ).toBeUndefined();
      } finally {
        await app.close();
      }
    });

    it('rejects non-webhook routes missing Origin/Referer even if SkipCsrfForVerifiedWebhook metadata is misused', () => {
      class SpoofedController {
        @SkipCsrfForVerifiedWebhook()
        postSpoofed(this: void) {
          return true;
        }
      }

      const guard = new CsrfGuard(
        new ConfigService({
          app: {
            corsOrigin: 'http://localhost:3001',
            corsAllowedOrigins: ['http://localhost:3001'],
          },
        }),
        new Reflector(),
      );

      const ctx = {
        getHandler: () => SpoofedController.prototype.postSpoofed,
        getClass: () => SpoofedController,
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'POST',
            path: '/api/quotes',
            headers: {},
          }),
        }),
      } as unknown as ExecutionContext;

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });
});
