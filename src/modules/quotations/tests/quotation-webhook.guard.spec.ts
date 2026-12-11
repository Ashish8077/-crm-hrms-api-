import {
  ExecutionContext,
  HttpStatus,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../../common/filters/global-exception.filter';
import { CsrfGuard } from '../../../common/guards/csrf.guard';
import { QuotationsController } from '../quotations.controller';
import { QuotationsService } from '../services/quotations.service';
import { QuotationWebhookGuard } from '../guards/quotation-webhook.guard';

describe('QuotationWebhookGuard', () => {
  const secret = 'quotation-webhook-secret-key-2026';

  const makeConfigService = (configuredSecret: string | undefined) =>
    ({
      get: jest.fn((key: string) => {
        if (
          key === 'quotations.emailWebhookSecret' ||
          key === 'QUOTATION_EMAIL_WEBHOOK_SECRET'
        ) {
          return configuredSecret;
        }
        if (key === 'app.corsAllowedOrigins') {
          return ['http://localhost:3001'];
        }
        if (key === 'app.corsOrigin') {
          return 'http://localhost:3001';
        }
        return undefined;
      }),
      getOrThrow: jest.fn((key: string) => {
        if (key === 'app.corsOrigin') {
          return 'http://localhost:3001';
        }
        throw new Error(`Missing key: ${key}`);
      }),
    }) as unknown as ConfigService;

  const makeContext = (
    headers: Record<string, string | undefined>,
    body: Record<string, unknown>,
    rawBody?: Buffer,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          headers,
          body,
          rawBody,
        }),
      }),
    }) as unknown as ExecutionContext;

  const expectUnauthorized = (fn: () => boolean) => {
    try {
      fn();
      throw new Error('Expected AppError');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({
        code: ErrorCode.UNAUTHORIZED,
        statusCode: HttpStatus.UNAUTHORIZED,
      });
    }
  };

  afterEach(() => {
    delete process.env.QUOTATION_EMAIL_WEBHOOK_SECRET;
  });

  describe('Unit validation against rawBody', () => {
    it('allows webhook requests with valid HMAC-SHA256 signature over exact rawBody', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const rawPayload = Buffer.from(
        '{"messageId": "msg-1", "event": "delivered"}',
        'utf8',
      );
      const sig = createHmac('sha256', secret).update(rawPayload).digest('hex');

      const ctx = makeContext(
        { 'x-webhook-signature': sig },
        { messageId: 'msg-1', event: 'delivered' },
        rawPayload,
      );
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('allows sha256= prefixed signatures computed over rawBody with fresh timestamp', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const body = { messageId: 'msg-2', event: 'opened' };
      const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
      const sig = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;

      const ctx = makeContext(
        {
          'x-webhook-signature': sig,
          'x-webhook-timestamp': String(Math.floor(Date.now() / 1000)),
        },
        body,
        rawBody,
      );
      expect(guard.canActivate(ctx)).toBe(true);
    });

    it('fails closed when rawBody is missing or empty (no JSON.stringify fallback)', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const body = { messageId: 'msg-1', event: 'delivered' };
      const sig = createHmac('sha256', secret)
        .update(JSON.stringify(body))
        .digest('hex');

      expectUnauthorized(() =>
        guard.canActivate(
          makeContext({ 'x-webhook-signature': sig }, body, undefined),
        ),
      );
      expectUnauthorized(() =>
        guard.canActivate(
          makeContext({ 'x-webhook-signature': sig }, body, Buffer.alloc(0)),
        ),
      );
    });

    it('rejects requests with modified body after signature generation', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const originalRaw = Buffer.from(
        '{"messageId":"msg-1","event":"delivered"}',
        'utf8',
      );
      const sig = createHmac('sha256', secret)
        .update(originalRaw)
        .digest('hex');
      const tamperedRaw = Buffer.from(
        '{"messageId":"msg-1","event":"bounced"}',
        'utf8',
      );

      expectUnauthorized(() =>
        guard.canActivate(
          makeContext(
            { 'x-webhook-signature': sig },
            { messageId: 'msg-1', event: 'delivered' },
            tamperedRaw,
          ),
        ),
      );
    });

    it('rejects requests when signature header is missing', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const rawBody = Buffer.from(
        JSON.stringify({ messageId: 'msg-1', event: 'delivered' }),
        'utf8',
      );
      const ctx = makeContext(
        {},
        { messageId: 'msg-1', event: 'delivered' },
        rawBody,
      );

      expectUnauthorized(() => guard.canActivate(ctx));
    });

    it('rejects requests with invalid HMAC signature', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const body = { messageId: 'msg-1', event: 'bounced' };
      const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
      const badSig = createHmac('sha256', 'wrong-secret-key-value-2026')
        .update(rawBody)
        .digest('hex');

      const ctx = makeContext({ 'x-webhook-signature': badSig }, body, rawBody);
      expectUnauthorized(() => guard.canActivate(ctx));
    });

    it('rejects requests with expired webhook timestamp', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(secret));
      const body = { messageId: 'msg-1', event: 'delivered' };
      const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
      const sig = createHmac('sha256', secret).update(rawBody).digest('hex');
      const tenMinutesAgoSec = String(Math.floor(Date.now() / 1000) - 600);

      const ctx = makeContext(
        {
          'x-webhook-signature': sig,
          'x-webhook-timestamp': tenMinutesAgoSec,
        },
        body,
        rawBody,
      );
      expectUnauthorized(() => guard.canActivate(ctx));
    });

    it('fails closed when webhook secret is not configured', () => {
      const guard = new QuotationWebhookGuard(makeConfigService(''));
      const body = { messageId: 'msg-1', event: 'delivered' };
      const rawBody = Buffer.from(JSON.stringify(body), 'utf8');
      const ctx = makeContext(
        { 'x-webhook-signature': 'a'.repeat(64) },
        body,
        rawBody,
      );

      expectUnauthorized(() => guard.canActivate(ctx));
    });
  });

  describe('HTTP Integration (rawBody: true + Global CsrfGuard + QuotationsController)', () => {
    let app: INestApplication<App>;
    let quotationsService: {
      handleEmailWebhook: jest.Mock;
      respondPortal: jest.Mock;
      create: jest.Mock;
      isUserAdminOrManager: jest.Mock;
    };

    beforeAll(async () => {
      quotationsService = {
        handleEmailWebhook: jest.fn().mockResolvedValue({ success: true }),
        respondPortal: jest.fn().mockResolvedValue({ success: true }),
        create: jest.fn().mockResolvedValue({ id: 'q1' }),
        isUserAdminOrManager: jest.fn().mockResolvedValue(false),
      };

      const moduleRef = await Test.createTestingModule({
        controllers: [QuotationsController],
        providers: [
          Reflector,
          QuotationWebhookGuard,
          { provide: QuotationsService, useValue: quotationsService },
          { provide: ConfigService, useValue: makeConfigService(secret) },
          { provide: APP_GUARD, useClass: CsrfGuard },
        ],
      }).compile();

      app = moduleRef.createNestApplication({ rawBody: true });
      app.setGlobalPrefix('api');
      app.enableVersioning({ type: VersioningType.URI });
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      app.useGlobalFilters(new GlobalExceptionFilter());
      await app.init();
    });

    afterAll(async () => {
      if (app) {
        await app.close();
      }
    });

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('accepts legitimate server-to-server webhook POST without Origin/Referer using exact raw bytes', async () => {
      const rawBodyText =
        '{\n  "messageId":  "msg-s2s-001",\n  "event":  "delivered"\n}';
      const sig = createHmac('sha256', secret)
        .update(Buffer.from(rawBodyText, 'utf8'))
        .digest('hex');

      const res = await request(app.getHttpServer())
        .post('/api/quotes/webhooks/email-delivery')
        .set('Content-Type', 'application/json')
        .set('x-webhook-signature', sig)
        .set('x-webhook-timestamp', String(Math.floor(Date.now() / 1000)))
        .send(rawBodyText)
        .expect(HttpStatus.OK);

      expect(res.body).toEqual({ success: true });
      expect(quotationsService.handleEmailWebhook).toHaveBeenCalledWith({
        messageId: 'msg-s2s-001',
        event: 'delivered',
      });
    });

    it('rejects webhook POST with missing or invalid signature with 401 (never bypassed into 200 or masked as 403)', async () => {
      const payload = JSON.stringify({
        messageId: 'msg-s2s-002',
        event: 'bounced',
      });

      await request(app.getHttpServer())
        .post('/api/quotes/webhooks/email-delivery')
        .set('Content-Type', 'application/json')
        .send(payload)
        .expect(HttpStatus.UNAUTHORIZED);

      const badSig = createHmac('sha256', 'wrong-secret-0123456789')
        .update(Buffer.from(payload, 'utf8'))
        .digest('hex');

      await request(app.getHttpServer())
        .post('/api/quotes/webhooks/email-delivery')
        .set('Content-Type', 'application/json')
        .set('x-webhook-signature', badSig)
        .send(payload)
        .expect(HttpStatus.UNAUTHORIZED);

      expect(quotationsService.handleEmailWebhook).not.toHaveBeenCalled();
    });

    it('rejects webhook POST when body is modified after signature generation', async () => {
      const originalBytes = JSON.stringify({
        messageId: 'msg-s2s-003',
        event: 'delivered',
      });
      const sig = createHmac('sha256', secret)
        .update(Buffer.from(originalBytes, 'utf8'))
        .digest('hex');
      const modifiedBytes = JSON.stringify({
        messageId: 'msg-s2s-003',
        event: 'bounced',
      });

      await request(app.getHttpServer())
        .post('/api/quotes/webhooks/email-delivery')
        .set('Content-Type', 'application/json')
        .set('x-webhook-signature', sig)
        .send(modifiedBytes)
        .expect(HttpStatus.UNAUTHORIZED);

      expect(quotationsService.handleEmailWebhook).not.toHaveBeenCalled();
    });

    it('keeps CSRF protection active on other quotation and portal POST routes without Origin/Referer', async () => {
      await request(app.getHttpServer())
        .post('/api/quotes')
        .set('Content-Type', 'application/json')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/quotes/portal/test-token/respond')
        .set('Content-Type', 'application/json')
        .send({ action: 'ACCEPT', digitalSignatureName: 'Alice' })
        .expect(HttpStatus.FORBIDDEN);

      expect(quotationsService.create).not.toHaveBeenCalled();
      expect(quotationsService.respondPortal).not.toHaveBeenCalled();
    });
  });
});
