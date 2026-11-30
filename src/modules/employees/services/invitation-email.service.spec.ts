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

      expect(createTransportSpy).toHaveBeenCalledWith({
        host: 'smtp.sendgrid.net',
        port: 587,
        secure: false,
        auth: {
          user: 'apikey',
          pass: 'SG.secret',
        },
      });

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

      expect(createTransportSpy).toHaveBeenCalledWith({
        host: 'localhost',
        port: 1025,
        secure: false,
      });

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

      expect(createTransportSpy).toHaveBeenCalledWith({
        host: '127.0.0.1',
        port: 1025,
        secure: false,
      });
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

      expect(createTransportSpy).toHaveBeenCalledWith({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: {
          user: 'test@gmail.com',
          pass: 'app-password',
        },
      });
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
  });
});
