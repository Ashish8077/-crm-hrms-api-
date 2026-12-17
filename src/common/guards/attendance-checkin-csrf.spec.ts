import { Controller, INestApplication, Logger, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { resolveCorsOriginConfig } from '../utils/cors-origin.util';
import { CsrfGuard } from './csrf.guard';

@Controller('v1/attendance')
class TestAttendanceController {
  @Post('check-in')
  checkIn() {
    return { checkedIn: true };
  }
}

async function createAttendanceCsrfApp(options: {
  nodeEnv: string;
  corsOriginRaw: string;
  corsDevOriginsRaw?: string;
}): Promise<INestApplication> {
  const { allowedOrigins } = resolveCorsOriginConfig(options);

  const moduleRef = await Test.createTestingModule({
    controllers: [TestAttendanceController],
    providers: [
      Reflector,
      {
        provide: ConfigService,
        useValue: {
          get: <T = unknown>(key: string, defaultValue?: T): T | undefined => {
            if (key === 'app.corsAllowedOrigins') {
              return allowedOrigins as unknown as T;
            }
            return defaultValue;
          },
        },
      },
      {
        provide: APP_GUARD,
        useClass: CsrfGuard,
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });

  await app.init();
  return app;
}

function getHttpServer(app: INestApplication): Parameters<typeof request>[0] {
  return app.getHttpServer() as Parameters<typeof request>[0];
}

describe('Attendance check-in CSRF regression (local dev & production)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reproduces 403 when .env.development omits http://localhost:3001 and logs non-secret diagnostics', async () => {
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const app = await createAttendanceCsrfApp({
      nodeEnv: 'development',
      corsOriginRaw: 'https://hrms.webmatictechnology.com',
      corsDevOriginsRaw: 'http://192.168.1.5:3001',
    });

    try {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', 'http://localhost:3001')
        .set('Referer', 'http://localhost:3001/attendance')
        .set('Cookie', 'access_token=super-secret-jwt-value')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: 'CSRF validation failed',
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'csrf_validation_failed',
          reason: 'origin_not_allowed',
          method: 'POST',
          path: '/api/v1/attendance/check-in',
          hasOriginHeader: true,
          hasRefererHeader: true,
          sourceOrigin: 'http://localhost:3001',
        }),
      );
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(
        'super-secret-jwt-value',
      );
    } finally {
      await app.close();
    }
  });

  describe('fixed local development allowlist', () => {
    let app: INestApplication;

    beforeEach(async () => {
      app = await createAttendanceCsrfApp({
        nodeEnv: 'development',
        corsOriginRaw: 'http://localhost:3001',
        corsDevOriginsRaw: 'http://192.168.1.5:3001,http://127.0.0.1:3001',
      });
    });

    afterEach(async () => {
      await app.close();
    });

    it.each([
      'http://localhost:3001',
      'http://127.0.0.1:3001',
      'http://192.168.1.5:3001',
    ])('allows POST /api/v1/attendance/check-in from %s', async (origin) => {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', origin)
        .set('Referer', `${origin}/attendance`)
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ checkedIn: true });
    });

    it('allows same-origin Referer fallback when Origin header is omitted', async () => {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Referer', 'http://localhost:3001/attendance')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ checkedIn: true });
    });

    it('rejects requests missing both Origin and Referer with 403 and logs reason', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: 'CSRF validation failed',
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'csrf_validation_failed',
          reason: 'missing_origin_and_referer',
          hasOriginHeader: false,
          hasRefererHeader: false,
        }),
      );
    });

    it('rejects malformed Origin header with 403 and logs reason', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', 'not-a-valid-origin')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(403);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'csrf_validation_failed',
          reason: 'invalid_origin_header',
          hasOriginHeader: true,
        }),
      );
    });

    it('rejects untrusted cross-site Origin with 403', async () => {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', 'https://evil.example.com')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: 'CSRF validation failed',
      });
    });
  });

  describe('production allowlist isolation', () => {
    let app: INestApplication;

    beforeEach(async () => {
      app = await createAttendanceCsrfApp({
        nodeEnv: 'production',
        corsOriginRaw: 'https://hrms.webmatictechnology.com',
        corsDevOriginsRaw: 'http://192.168.1.5:3001,http://127.0.0.1:3001',
      });
    });

    afterEach(async () => {
      await app.close();
    });

    it('allows https://hrms.webmatictechnology.com in production', async () => {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', 'https://hrms.webmatictechnology.com')
        .set('Referer', 'https://hrms.webmatictechnology.com/attendance')
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ checkedIn: true });
    });

    it.each([
      'http://localhost:3001',
      'http://127.0.0.1:3001',
      'http://192.168.1.5:3001',
      'http://hrms.webmatictechnology.com',
      'https://evil.webmatictechnology.com',
    ])('rejects %s in production', async (origin) => {
      const response = await request(getHttpServer(app))
        .post('/api/v1/attendance/check-in')
        .set('Origin', origin)
        .send({ workMode: 'OFFICE' });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: 'CSRF validation failed',
      });
    });
  });
});
