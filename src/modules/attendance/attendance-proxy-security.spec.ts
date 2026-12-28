/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { HttpStatus, INestApplication, VersioningType } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import {
  ExpressTrustProxySetting,
  isIpAllowed,
  normalizeClientIp,
  parseTrustedProxyConfig,
} from '../../common/utils/ip-validation.util';
import { AttendanceController } from './attendance.controller';
import { ShiftController } from './shift.controller';
import { WorkModeRequestsController } from './work-mode-requests.controller';
import { AttendanceSource } from './constants/attendance.constant';
import { AttendanceService } from './services/attendance.service';
import { ShiftService } from './services/shift.service';
import { WorkModeRequestService } from './services/work-mode-request.service';
import { ATTENDANCE_IP_POLICY_MESSAGES } from './utils/attendance-ip-policy.util';

describe('Attendance Strict Trusted Proxy Security (HTTP)', () => {
  const testUserId = new Types.ObjectId();

  const createTestApp = async (trustProxySetting: ExpressTrustProxySetting) => {
    const assertOfficeIp = (ipAddress: string | null) => {
      const allowed = isIpAllowed(ipAddress, [
        '192.168.1.0/24',
        '198.51.100.25',
      ]);
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
          HttpStatus.FORBIDDEN,
        );
      }
    };

    const attendanceService = {
      checkIn: jest.fn(
        (
          _userId: Types.ObjectId,
          _dto: unknown,
          metadata: { ipAddress: string | null; userAgent: string | null },
        ) => {
          assertOfficeIp(metadata.ipAddress);
          return {
            id: new Types.ObjectId().toString(),
            checkInIp: metadata.ipAddress,
          };
        },
      ),
      checkOut: jest.fn(
        (
          _userId: Types.ObjectId,
          _dto: unknown,
          metadata: { ipAddress: string | null; userAgent: string | null },
        ) => {
          assertOfficeIp(metadata.ipAddress);
          return {
            id: new Types.ObjectId().toString(),
            checkOutIp: metadata.ipAddress,
            checkOutLocation: {
              isIpVerified: true,
            },
          };
        },
      ),
      startBreak: jest.fn(
        (
          _userId: Types.ObjectId,
          _dto: unknown,
          metadata: { ipAddress: string | null; userAgent: string | null },
        ) => {
          assertOfficeIp(metadata.ipAddress);
          return { id: new Types.ObjectId().toString(), status: 'ON_BREAK' };
        },
      ),
      endBreak: jest.fn(
        (
          _userId: Types.ObjectId,
          _dto: unknown,
          metadata: { ipAddress: string | null; userAgent: string | null },
        ) => {
          assertOfficeIp(metadata.ipAddress);
          return { id: new Types.ObjectId().toString(), status: 'CHECKED_IN' };
        },
      ),
    };

    const shiftService = {
      create: jest.fn().mockResolvedValue({ id: new Types.ObjectId() }),
    };

    const workModeRequestService = {
      createRequest: jest.fn().mockResolvedValue({ id: new Types.ObjectId() }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [
        AttendanceController,
        ShiftController,
        WorkModeRequestsController,
      ],
      providers: [
        { provide: AttendanceService, useValue: attendanceService },
        { provide: ShiftService, useValue: shiftService },
        {
          provide: WorkModeRequestService,
          useValue: workModeRequestService,
        },
      ],
    }).compile();

    const app: INestApplication<App> = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Request validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.use(
      (
        req: { user?: { userId: Types.ObjectId; sessionId: Types.ObjectId } },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = { userId: testUserId, sessionId: new Types.ObjectId() };
        next();
      },
    );
    app.getHttpAdapter().getInstance().set('trust proxy', trustProxySetting);
    await app.init();

    return {
      app,
      attendanceService,
      shiftService,
      workModeRequestService,
    };
  };

  it('ignores spoofed X-Forwarded-For on untrusted direct requests (trust proxy = false)', async () => {
    const { app, attendanceService, shiftService } = await createTestApp(
      parseTrustedProxyConfig('false'),
    );

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '192.168.1.100')
        .set('X-Real-IP', '192.168.1.100')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.FORBIDDEN);

      const [, , metadata] = attendanceService.checkIn.mock.calls[0];
      expect(metadata.ipAddress).not.toBe('192.168.1.100');
      expect(['127.0.0.1', '::1']).toContain(metadata.ipAddress);
      expect(res.body.error.message).toBe(
        ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
      );
      expect(res.body.error.message).not.toContain(metadata.ipAddress);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/check-out')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/break/end')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/shifts')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({
          name: 'Morning',
          code: 'MORN',
          startTime: '09:00',
          endTime: '18:00',
        })
        .expect(HttpStatus.CREATED);

      const [, , shiftMeta] = shiftService.create.mock.calls[0];
      expect(shiftMeta.ipAddress).toBe(metadata.ipAddress);
    } finally {
      await app.close();
    }
  });

  it('ignores spoofed X-Forwarded-For when peer IP is not in explicit trusted proxy allowlist', async () => {
    const { app, attendanceService, workModeRequestService } =
      await createTestApp(
        parseTrustedProxyConfig('', '10.0.0.10,172.16.0.0/12'),
      );

    try {
      await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.FORBIDDEN);

      const [, , metadata] = attendanceService.checkIn.mock.calls[0];
      expect(['127.0.0.1', '::1']).toContain(metadata.ipAddress);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/work-mode-requests')
        .set('X-Forwarded-For', '192.168.1.100')
        .send({
          requestType: 'WFH',
          startDate: '2026-12-10',
          endDate: '2026-12-10',
          reason: 'Work from home',
        })
        .expect(HttpStatus.CREATED);

      const [, , wmrMeta] = workModeRequestService.createRequest.mock.calls[0];
      expect(wmrMeta.ipAddress).toBe(metadata.ipAddress);
    } finally {
      await app.close();
    }
  });

  it('detects approved public office IP forwarded by trusted Next.js loopback proxy and blocks unapproved public IP for check-in/check-out', async () => {
    const { app, attendanceService } = await createTestApp(
      parseTrustedProxyConfig('loopback'),
    );

    try {
      const checkInOk = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '198.51.100.25')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.CREATED);

      expect(checkInOk.body.data.checkInIp).toBe('198.51.100.25');

      const checkOutOk = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-out')
        .set('X-Forwarded-For', '::ffff:198.51.100.25')
        .send({})
        .expect(HttpStatus.OK);

      expect(checkOutOk.body.data.checkOutIp).toBe('198.51.100.25');
      expect(checkOutOk.body.data.checkOutLocation.isIpVerified).toBe(true);

      const unapprovedRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.FORBIDDEN);

      expect(unapprovedRes.body.error.message).toBe(
        ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
      );
      expect(attendanceService.checkIn.mock.calls[1][2].ipAddress).toBe(
        '203.0.113.99',
      );

      await request(app.getHttpServer())
        .post('/api/v1/attendance/check-out')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/break/end')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({})
        .expect(HttpStatus.FORBIDDEN);

      // ValidationPipe forbids clients from smuggled workMode/isRemote flags on checkout or breaks
      await request(app.getHttpServer())
        .post('/api/v1/attendance/check-out')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ workMode: 'WORK_FROM_HOME' })
        .expect(HttpStatus.BAD_REQUEST);

      await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ workMode: 'ON_DUTY' })
        .expect(HttpStatus.BAD_REQUEST);
    } finally {
      await app.close();
    }
  });

  it('accepts and normalizes client IP forwarded by trusted loopback proxy, but stops at spoofed untrusted intermediate hops', async () => {
    const { app, attendanceService } = await createTestApp(
      parseTrustedProxyConfig('loopback'),
    );

    try {
      // Trusted loopback forwarding IPv4-mapped client IP -> normalized cleanly
      const okRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '::ffff:192.168.1.100')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.CREATED);

      expect(okRes.body.data.checkInIp).toBe('192.168.1.100');
      expect(attendanceService.checkIn.mock.calls[0][2].ipAddress).toBe(
        '192.168.1.100',
      );

      // Multi-hop spoofed header: attacker sends spoofed allowed IP on the left via untrusted intermediate IP
      const spoofedRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '192.168.1.100, 198.51.100.77')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.FORBIDDEN);

      const [, , spoofMeta] = attendanceService.checkIn.mock.calls[1];
      expect(spoofMeta.ipAddress).toBe('198.51.100.77');
      expect(spoofedRes.body.error.message).toBe(
        ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
      );
    } finally {
      await app.close();
    }
  });

  it('supports multi-hop chain when both loopback and explicit CIDR proxy hops are configured', async () => {
    const { app, attendanceService } = await createTestApp(
      parseTrustedProxyConfig('loopback', '10.20.0.0/16'),
    );

    try {
      const okRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/check-in')
        .set('X-Forwarded-For', '192.168.1.150, 10.20.30.40')
        .send({ source: AttendanceSource.WEB })
        .expect(HttpStatus.CREATED);

      expect(okRes.body.data.checkInIp).toBe(
        normalizeClientIp('192.168.1.150'),
      );
      expect(attendanceService.checkIn.mock.calls[0][2].ipAddress).toBe(
        '192.168.1.150',
      );
    } finally {
      await app.close();
    }
  });

  it('rejects client-supplied IP/simulation spoofing fields in POST /api/v1/attendance/check-in via ValidationPipe', async () => {
    const { app, attendanceService } = await createTestApp(
      parseTrustedProxyConfig('loopback'),
    );

    try {
      for (const spoofPayload of [
        { source: AttendanceSource.WEB, isSimulatedIp: true },
        { source: AttendanceSource.WEB, simulatedIp: '122.161.64.85' },
        { source: AttendanceSource.WEB, checkInIp: '122.161.64.85' },
        { source: AttendanceSource.WEB, isIpVerified: true },
      ]) {
        await request(app.getHttpServer())
          .post('/api/v1/attendance/check-in')
          .set('X-Forwarded-For', '192.168.1.150')
          .send(spoofPayload)
          .expect(HttpStatus.BAD_REQUEST);
      }

      expect(attendanceService.checkIn).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
