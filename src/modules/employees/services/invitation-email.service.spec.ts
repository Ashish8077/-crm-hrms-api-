import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { InvitationEmailService } from './invitation-email.service';

describe('InvitationEmailService', () => {
  let service: InvitationEmailService;
  let mockConfigService: { get: jest.Mock };
  let mockSendMail: jest.Mock<Promise<unknown>, [nodemailer.SendMailOptions]>;

  beforeEach(() => {
    mockSendMail = jest
      .fn<Promise<unknown>, [nodemailer.SendMailOptions]>()
      .mockResolvedValue({ messageId: 'msg-123' });

    mockConfigService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'FRONTEND_URL':
            return 'https://portal.company.com';
          case 'APP_NAME':
            return 'Acme HRMS';
          case 'SMTP_FROM':
            return '"Acme HR" <hr@acme.com>';
          case 'SMTP_HOST':
            return 'smtp.example.com';
          case 'SMTP_PORT':
            return 587;
          case 'SMTP_USER':
            return 'user';
          case 'SMTP_PASS':
            return 'pass';
          default:
            return undefined;
        }
      }),
    };

    service = new InvitationEmailService(
      mockConfigService as unknown as ConfigService,
    );
    service.onModuleInit();
    // Inject mock sendMail into initialized transporter
    (
      service as unknown as { transporter: { sendMail: jest.Mock } }
    ).transporter = {
      sendMail: mockSendMail,
    };
  });

  it('should initialize and send an invitation email with correct contents and link', async () => {
    const rawToken =
      '4f8d2b9a7c1e5f3a6b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a';
    const expiresAt = new Date('2026-12-06T12:00:00.000Z');

    const result = await service.sendInvitationEmail({
      to: 'new.hire@acme.com',
      recipientName: 'Alice Cooper',
      rawToken,
      expiresAt,
    });

    expect(result).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);

    const callArgs = mockSendMail.mock.calls[0][0];
    expect(callArgs.to).toBe('new.hire@acme.com');
    expect(callArgs.from).toBe('"Acme HR" <hr@acme.com>');
    expect(callArgs.subject).toBe('Invitation to join Acme HRMS');

    // Expected link containing raw token
    const expectedLink = `https://portal.company.com/accept-invitation?token=${rawToken}`;
    const textContent = typeof callArgs.text === 'string' ? callArgs.text : '';
    const htmlContent = typeof callArgs.html === 'string' ? callArgs.html : '';

    expect(textContent).toContain(expectedLink);
    expect(htmlContent).toContain(expectedLink);

    // Verify recipient name and expiry information
    expect(textContent).toContain('Alice Cooper');
    expect(textContent).toContain('7 days');
    expect(htmlContent).toContain('Alice Cooper');
    expect(htmlContent).toContain('7 days');
  });

  it('should return false if transporter.sendMail throws an error without bubbling exception', async () => {
    mockSendMail.mockRejectedValue(new Error('Connection refused'));

    const result = await service.sendInvitationEmail({
      to: 'fail@acme.com',
      recipientName: 'Bob Builder',
      rawToken: 'sometoken123',
      expiresAt: new Date(),
    });

    expect(result).toBe(false);
  });

  it('should fallback to default frontend URL and company name if configuration is missing in non-production', async () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV' || key === 'app.nodeEnv') return 'development';
      return undefined;
    });

    const fallbackService = new InvitationEmailService(
      mockConfigService as unknown as ConfigService,
    );
    fallbackService.onModuleInit();
    (
      fallbackService as unknown as {
        transporter: { sendMail: jest.Mock } | null;
      }
    ).transporter = {
      sendMail: mockSendMail,
    };

    const result = await fallbackService.sendInvitationEmail({
      to: 'fallback@acme.com',
      recipientName: 'Charlie',
      rawToken: 'token456',
      expiresAt: new Date(),
    });

    expect(result).toBe(true);
    const callArgs = mockSendMail.mock.calls[0][0];
    const subject =
      typeof callArgs.subject === 'string' ? callArgs.subject : '';
    const text = typeof callArgs.text === 'string' ? callArgs.text : '';
    expect(subject).toContain('CRM + HRMS Portal');
    expect(text).toContain(
      'http://localhost:3000/accept-invitation?token=token456',
    );
  });

  describe('Production SMTP Safety & Fallback Guard', () => {
    it('should disable transporter and return false without throwing when SMTP config is missing in production', async () => {
      const prodConfigService = {
        get: jest.fn((key: string) => {
          if (key === 'NODE_ENV' || key === 'app.nodeEnv') return 'production';
          // All SMTP variables missing
          return undefined;
        }),
      };

      const prodService = new InvitationEmailService(
        prodConfigService as unknown as ConfigService,
      );
      prodService.onModuleInit();

      // Transporter should be null in production when SMTP is missing
      expect(
        (
          prodService as unknown as {
            transporter: nodemailer.Transporter | null;
          }
        ).transporter,
      ).toBeNull();

      const result = await prodService.sendInvitationEmail({
        to: 'employee@company.com',
        recipientName: 'Diana Prince',
        rawToken: 'secretrawtoken789',
        expiresAt: new Date(),
      });

      expect(result).toBe(false);
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('should initialize real SMTP transporter when SMTP configuration is provided in production', () => {
      const prodConfigService = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'NODE_ENV':
            case 'app.nodeEnv':
              return 'production';
            case 'SMTP_HOST':
              return 'smtp.sendgrid.net';
            case 'SMTP_PORT':
              return 465;
            case 'SMTP_USER':
              return 'apikey';
            case 'SMTP_PASS':
              return 'SG.secret';
            default:
              return undefined;
          }
        }),
      };

      const prodService = new InvitationEmailService(
        prodConfigService as unknown as ConfigService,
      );
      prodService.onModuleInit();

      expect(
        (
          prodService as unknown as {
            transporter: nodemailer.Transporter | null;
          }
        ).transporter,
      ).not.toBeNull();
    });
  });

  describe('SMTP Transporter Initialization', () => {
    let createTransportSpy: jest.SpyInstance;

    beforeEach(() => {
      createTransportSpy = jest.spyOn(nodemailer, 'createTransport');
    });

    afterEach(() => {
      createTransportSpy.mockRestore();
    });

    it('should initialize real authenticated SMTP transporter when SMTP_HOST, user, and pass are provided', () => {
      const configService = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'SMTP_HOST':
              return 'smtp.sendgrid.net';
            case 'SMTP_PORT':
              return 587;
            case 'SMTP_USER':
              return 'apikey';
            case 'SMTP_PASS':
              return 'SG.secret';
            default:
              return undefined;
          }
        }),
      };

      const testService = new InvitationEmailService(
        configService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(createTransportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.sendgrid.net',
          port: 587,
          secure: false,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
          auth: {
            user: 'apikey',
            pass: 'SG.secret',
          },
        }),
      );

      expect(
        (
          testService as unknown as {
            transporter: nodemailer.Transporter | null;
          }
        ).transporter,
      ).not.toBeNull();
    });

    it('should initialize real unauthenticated SMTP transporter (e.g. Mailpit) when SMTP_HOST is provided without auth', () => {
      const mailpitConfigService = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'SMTP_HOST':
              return 'localhost';
            case 'SMTP_PORT':
              return 1025;
            default:
              return undefined;
          }
        }),
      };

      const testService = new InvitationEmailService(
        mailpitConfigService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(createTransportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'localhost',
          port: 1025,
          secure: false,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        }),
      );

      const transporter = (
        testService as unknown as {
          transporter: nodemailer.Transporter | null;
        }
      ).transporter;
      expect(transporter).not.toBeNull();
    });

    it('should omit auth if SMTP_USER and SMTP_PASS are empty strings (Mailpit convention)', () => {
      const mailpitConfigService = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'SMTP_HOST':
              return '127.0.0.1';
            case 'SMTP_PORT':
              return 1025;
            case 'SMTP_USER':
              return '';
            case 'SMTP_PASS':
              return '';
            default:
              return undefined;
          }
        }),
      };

      const testService = new InvitationEmailService(
        mailpitConfigService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(createTransportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host: '127.0.0.1',
          port: 1025,
          secure: false,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        }),
      );
    });

    it('should set secure: true when SMTP_PORT is 465', () => {
      const sslConfigService = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'SMTP_HOST':
              return 'smtp.gmail.com';
            case 'SMTP_PORT':
              return 465;
            case 'SMTP_USER':
              return 'test@gmail.com';
            case 'SMTP_PASS':
              return 'app-password';
            default:
              return undefined;
          }
        }),
      };

      const testService = new InvitationEmailService(
        sslConfigService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(createTransportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
          tls: {
            servername: 'smtp.gmail.com',
            minVersion: 'TLSv1.2',
          },
          auth: {
            user: 'test@gmail.com',
            pass: 'app-password',
          },
        }),
      );
    });

    it('should disable transporter and return emailSent: false when SMTP_HOST is missing (no jsonTransport fallback)', async () => {
      const missingConfigService = {
        get: jest.fn((key: string) => {
          if (key === 'NODE_ENV') return 'development';
          return undefined;
        }),
      };

      const testService = new InvitationEmailService(
        missingConfigService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(
        (
          testService as unknown as {
            transporter: nodemailer.Transporter | null;
          }
        ).transporter,
      ).toBeNull();
      expect(createTransportSpy).not.toHaveBeenCalled();

      const result = await testService.sendInvitationEmail({
        to: 'new.hire@acme.com',
        recipientName: 'Alice Cooper',
        rawToken: 'sometoken',
        expiresAt: new Date(),
      });

      expect(result).toBe(false);
    });

    it('should disable transporter when SMTP_HOST is only whitespace', () => {
      const blankConfigService = {
        get: jest.fn((key: string) => {
          if (key === 'SMTP_HOST') return '   ';
          return undefined;
        }),
      };

      const testService = new InvitationEmailService(
        blankConfigService as unknown as ConfigService,
      );
      testService.onModuleInit();

      expect(
        (
          testService as unknown as {
            transporter: nodemailer.Transporter | null;
          }
        ).transporter,
      ).toBeNull();
      expect(createTransportSpy).not.toHaveBeenCalled();
    });

    it('trims SMTP credentials, honors smtp.from, and configures port 465 TLS SNI cleanly', async () => {
      const hostgatorConfig = {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'app.nodeEnv':
              return 'production';
            case 'smtp.host':
              return ' mail.webmatictechnology.com ';
            case 'smtp.port':
              return 465;
            case 'smtp.user':
              return ' no-reply@webmatictechnology.com ';
            case 'smtp.pass':
              return '  smtp-secret-pass\r\n ';
            case 'smtp.from':
              return ' "CRM HRMS" <no-reply@webmatictechnology.com> ';
            case 'FRONTEND_URL':
              return 'https://portal.webmatictechnology.com/';
            default:
              return undefined;
          }
        }),
      };

      const hgService = new InvitationEmailService(
        hostgatorConfig as unknown as ConfigService,
      );
      hgService.onModuleInit();

      expect(createTransportSpy).toHaveBeenCalledWith({
        host: 'mail.webmatictechnology.com',
        port: 465,
        secure: true,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        tls: {
          servername: 'mail.webmatictechnology.com',
          minVersion: 'TLSv1.2',
        },
        auth: {
          user: 'no-reply@webmatictechnology.com',
          pass: 'smtp-secret-pass',
        },
      });

      const sendMock = jest.fn().mockResolvedValue({
        messageId: '<hg-1@webmatictechnology.com>',
        accepted: ['hire@webmatictechnology.com'],
        rejected: [],
        response: '250 OK id=1tAbCd',
      });
      (
        hgService as unknown as {
          transporter: { sendMail: jest.Mock; verify?: jest.Mock };
        }
      ).transporter = {
        sendMail: sendMock,
        verify: jest.fn().mockResolvedValue(true),
      };

      const verified = await hgService.verifyConnection();
      expect(verified).toBe(true);

      const sent = await hgService.sendInvitationEmail({
        to: 'hire@webmatictechnology.com',
        recipientName: 'Disha Tiwari',
        rawToken: 'raw_token_should_not_be_logged',
        expiresAt: new Date('2026-12-23T12:00:00.000Z'),
      });
      expect(sent).toBe(true);
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          from: '"CRM HRMS" <no-reply@webmatictechnology.com>',
          to: 'hire@webmatictechnology.com',
        }),
      );
    });

    it('returns false and logs error when SMTP rejects recipient or accepts zero recipients', async () => {
      const errorSpy = jest
        .spyOn(
          (service as unknown as { logger: { error: jest.Mock } }).logger,
          'error',
        )
        .mockImplementation();

      mockSendMail.mockResolvedValueOnce({
        messageId: '<rej-1@mail.com>',
        accepted: [],
        rejected: ['bad@recipient.com'],
        response: '550 5.1.1 User Unknown',
      });

      const result = await service.sendInvitationEmail({
        to: 'bad@recipient.com',
        recipientName: 'Bad Recipient',
        rawToken: 'secret_invite_token_xyz',
        expiresAt: new Date(),
      });

      expect(result).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('SMTP rejected invitation email'),
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('rejected=bad@recipient.com'),
      );
      errorSpy.mockRestore();
    });

    it('logs sanitized SMTP diagnostic details on auth failure without leaking credentials or raw token', async () => {
      const errorSpy = jest
        .spyOn(
          (service as unknown as { logger: { error: jest.Mock } }).logger,
          'error',
        )
        .mockImplementation();

      const smtpErr = Object.assign(
        new Error(
          'Invalid login: 535 Incorrect authentication data (?token=secret_invite_token_999)',
        ),
        {
          code: 'EAUTH',
          responseCode: 535,
          command: 'AUTH LOGIN',
          response: '535 Incorrect authentication data',
        },
      );
      mockSendMail.mockRejectedValueOnce(smtpErr);

      const result = await service.sendInvitationEmail({
        to: 'user@company.com',
        recipientName: 'Ravi',
        rawToken: 'secret_invite_token_999',
        expiresAt: new Date(),
      });

      expect(result).toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const loggedSummary = String(errorSpy.mock.calls[0]?.[0] ?? '');
      expect(loggedSummary).toContain('code=EAUTH');
      expect(loggedSummary).toContain('responseCode=535');
      expect(loggedSummary).toContain('command=AUTH LOGIN');
      expect(loggedSummary).not.toContain('secret_invite_token_999');
      expect(loggedSummary).not.toContain('pass');

      errorSpy.mockRestore();
    });
  });

  describe('Frontend Invitation URL Resolution', () => {
    const createServiceWithConfig = (values: Record<string, unknown>) => {
      const cfg = {
        get: jest.fn((key: string) => values[key]),
      };
      const svc = new InvitationEmailService(cfg as unknown as ConfigService);
      svc.onModuleInit();
      const sendMock = jest
        .fn<Promise<unknown>, [nodemailer.SendMailOptions]>()
        .mockResolvedValue({
          messageId: '<url-test@webmatictechnology.com>',
          accepted: ['new.hire@webmatictechnology.com'],
          rejected: [],
          response: '250 OK',
        });
      (
        svc as unknown as {
          transporter: {
            sendMail: jest.Mock<Promise<unknown>, [nodemailer.SendMailOptions]>;
          };
        }
      ).transporter = { sendMail: sendMock };
      return { svc, sendMock };
    };

    it('generates identical HTTPS production URLs in text and HTML without double slashes and logs portalOrigin only', async () => {
      const { svc, sendMock } = createServiceWithConfig({
        'app.nodeEnv': 'production',
        'app.frontendUrl': 'https://hrms.webmatictechnology.com',
        FRONTEND_URL: 'https://hrms.webmatictechnology.com///',
        'app.corsOrigin': 'http://localhost:3001',
        'smtp.host': 'mail.webmatictechnology.com',
        'smtp.port': 465,
        'smtp.user': 'no-reply@webmatictechnology.com',
        'smtp.pass': 'smtp-pass',
        'smtp.from': '"CRM HRMS" <no-reply@webmatictechnology.com>',
      });
      const logSpy = jest
        .spyOn(
          (svc as unknown as { logger: { log: (msg: unknown) => void } })
            .logger,
          'log',
        )
        .mockImplementation();

      const rawToken = 'abc+123/def==';
      const sent = await svc.sendInvitationEmail({
        to: 'new.hire@webmatictechnology.com',
        recipientName: 'Disha Tiwari',
        rawToken,
        expiresAt: new Date('2026-12-23T12:00:00.000Z'),
      });

      expect(sent).toBe(true);
      const expectedUrl =
        'https://hrms.webmatictechnology.com/accept-invitation?token=abc%2B123%2Fdef%3D%3D';
      const mailArgs = sendMock.mock.calls[0]?.[0];
      expect(mailArgs?.text).toContain(expectedUrl);
      expect(mailArgs?.html).toContain(expectedUrl);
      expect(mailArgs?.text).not.toContain('localhost');
      expect(mailArgs?.html).not.toContain('localhost');
      expect(mailArgs?.text).not.toContain('.com//accept-invitation');

      const logMessages = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logMessages).toContain(
        'portalOrigin=https://hrms.webmatictechnology.com',
      );
      expect(logMessages).not.toContain(rawToken);
      expect(logMessages).not.toContain('abc%2B123');
      logSpy.mockRestore();
    });

    it('preserves local development frontend URL when NODE_ENV=development', async () => {
      const { svc, sendMock } = createServiceWithConfig({
        'app.nodeEnv': 'development',
        FRONTEND_URL: 'http://localhost:3001/',
        'smtp.host': 'localhost',
        'smtp.port': 1025,
      });

      const sent = await svc.sendInvitationEmail({
        to: 'dev.hire@example.com',
        recipientName: 'Dev User',
        rawToken: 'devtoken1234567890',
        expiresAt: new Date('2026-12-23T12:00:00.000Z'),
      });

      expect(sent).toBe(true);
      const mailArgs = sendMock.mock.calls[0]?.[0];
      expect(mailArgs?.text).toContain(
        'http://localhost:3001/accept-invitation?token=devtoken1234567890',
      );
      expect(mailArgs?.html).toContain(
        'http://localhost:3001/accept-invitation?token=devtoken1234567890',
      );
    });

    it('refuses localhost/CORS fallback when production frontend URL is missing or points to localhost', async () => {
      const origFrontendUrl = process.env.FRONTEND_URL;
      const origAppBaseUrl = process.env.APP_BASE_URL;
      delete process.env.FRONTEND_URL;
      delete process.env.APP_BASE_URL;

      try {
        const missingProd = createServiceWithConfig({
          'app.nodeEnv': 'production',
          'app.corsOrigin': 'http://localhost:3001',
          'smtp.host': 'mail.webmatictechnology.com',
          'smtp.port': 465,
          'smtp.user': 'no-reply@webmatictechnology.com',
          'smtp.pass': 'smtp-pass',
        });

        const missingResult = await missingProd.svc.sendInvitationEmail({
          to: 'user@example.com',
          recipientName: 'Prod Missing',
          rawToken: 'tokenprod123456',
          expiresAt: new Date(),
        });
        expect(missingResult).toBe(false);
        expect(missingProd.sendMock).not.toHaveBeenCalled();

        const localhostProd = createServiceWithConfig({
          'app.nodeEnv': 'production',
          FRONTEND_URL: 'http://localhost:3001',
          'smtp.host': 'mail.webmatictechnology.com',
          'smtp.port': 465,
          'smtp.user': 'no-reply@webmatictechnology.com',
          'smtp.pass': 'smtp-pass',
        });

        const localhostResult = await localhostProd.svc.sendInvitationEmail({
          to: 'user@example.com',
          recipientName: 'Prod Localhost',
          rawToken: 'tokenprod123456',
          expiresAt: new Date(),
        });
        expect(localhostResult).toBe(false);
        expect(localhostProd.sendMock).not.toHaveBeenCalled();
      } finally {
        if (origFrontendUrl !== undefined) {
          process.env.FRONTEND_URL = origFrontendUrl;
        }
        if (origAppBaseUrl !== undefined) {
          process.env.APP_BASE_URL = origAppBaseUrl;
        }
      }
    });
  });
});
