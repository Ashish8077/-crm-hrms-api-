import { envValidationSchema } from './env.validation';
import configuration from './configuration';
import { shouldEnableSwagger } from './swagger.config';
import { ConfigService } from '@nestjs/config';

interface ValidatedEnv {
  NODE_ENV: string;
  COOKIE_SECURE?: boolean;
  TRUST_PROXY?: string | boolean | number;
  TRUSTED_PROXY_IPS?: string;
  SWAGGER_ENABLED?: boolean;
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM?: string;
}

describe('envValidationSchema', () => {
  const baseValidEnv = {
    PORT: 3000,
    MONGODB_URI: 'mongodb://localhost:27017/test_db',
    CORS_ORIGIN: 'http://localhost:3000',
    SUPER_ADMIN_EMAIL: 'admin@company.com',
    SUPER_ADMIN_PASSWORD: 'superSecretPassword123',
    REDIS_URL: 'redis://localhost:6379',
    REDIS_KEY_HMAC_SECRET: 'a'.repeat(32),
    JWT_SECRET: 'b'.repeat(32),
    AWS_ACCESS_KEY_ID: 'aws-key-id',
    AWS_SECRET_ACCESS_KEY: 'aws-secret-key',
    AWS_S3_BUCKET_NAME: 'company-test-bucket',
  };

  describe('Non-Production Environments (development / test)', () => {
    it('validates successfully in development mode even when SMTP credentials are completely omitted', () => {
      const devEnv = {
        ...baseValidEnv,
        NODE_ENV: 'development',
      };

      const result = envValidationSchema.validate(devEnv);
      expect(result.error).toBeUndefined();
      const value = result.value as ValidatedEnv;
      expect(value.NODE_ENV).toBe('development');
      expect(value.SMTP_PORT).toBe(587); // Default
    });

    it('validates successfully in test mode without SMTP credentials', () => {
      const testEnv = {
        ...baseValidEnv,
        NODE_ENV: 'test',
      };

      const result = envValidationSchema.validate(testEnv);
      expect(result.error).toBeUndefined();
    });

    it('validates successfully in development mode when SMTP_USER and SMTP_PASS are empty strings (e.g. Mailpit)', () => {
      const mailpitEnv = {
        ...baseValidEnv,
        NODE_ENV: 'development',
        SMTP_HOST: 'localhost',
        SMTP_PORT: 1025,
        SMTP_USER: '',
        SMTP_PASS: '',
        SMTP_FROM: '',
        FRONTEND_URL: '',
        APP_NAME: '',
      };

      const result = envValidationSchema.validate(mailpitEnv);
      expect(result.error).toBeUndefined();
    });
  });

  describe('Production Environment', () => {
    it('fails validation in production if SMTP_HOST is missing', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_USER: 'smtp-user',
        SMTP_PASS: 'smtp-pass',
      };

      const { error } = envValidationSchema.validate(prodEnv);
      expect(error).toBeDefined();
      expect(error?.message).toContain('"SMTP_HOST" is required');
    });

    it('fails validation in production if SMTP_USER is missing', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_PASS: 'smtp-pass',
      };

      const { error } = envValidationSchema.validate(prodEnv);
      expect(error).toBeDefined();
      expect(error?.message).toContain('"SMTP_USER" is required');
    });

    it('fails validation in production if SMTP_PASS is missing', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
      };

      const { error } = envValidationSchema.validate(prodEnv);
      expect(error).toBeDefined();
      expect(error?.message).toContain('"SMTP_PASS" is required');
    });

    it('passes validation in production when all required SMTP credentials are provided', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_PORT: 465,
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid_production_secret_key',
        SMTP_FROM: '"HR Team" <hr@company.com>',
        FRONTEND_URL: 'https://app.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
      };

      const result = envValidationSchema.validate(prodEnv);
      expect(result.error).toBeUndefined();
      const value = result.value as ValidatedEnv;
      expect(value.SMTP_HOST).toBe('smtp.sendgrid.net');
      expect(value.SMTP_PORT).toBe(465);
      expect(value.SMTP_USER).toBe('apikey');
      expect(value.SMTP_PASS).toBe('SG.valid_production_secret_key');
      expect(value.SMTP_FROM).toBe('"HR Team" <hr@company.com>');
    });

    it('P1.4: enforces EMAIL_WEBHOOK_SECRET and FRONTEND_URL/APP_BASE_URL in production', () => {
      const missingSecret = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        APP_BASE_URL: 'https://crm.company.com',
      };
      expect(
        envValidationSchema.validate(missingSecret).error?.message,
      ).toContain('"EMAIL_WEBHOOK_SECRET" is required');

      const missingPortalBase = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
      };
      expect(
        envValidationSchema.validate(missingPortalBase).error?.message,
      ).toContain('FRONTEND_URL or APP_BASE_URL');
    });

    it('rejects localhost or loopback FRONTEND_URL/APP_BASE_URL in production while preserving development localhost', () => {
      const origEnv = { ...process.env };
      try {
        for (const badProdUrl of [
          'http://localhost:3001',
          'https://127.0.0.1:3001',
          'http://sub.localhost:3001',
        ]) {
          expect(
            envValidationSchema.validate({
              ...baseValidEnv,
              NODE_ENV: 'production',
              SMTP_HOST: 'mail.webmatictechnology.com',
              SMTP_PORT: 465,
              SMTP_USER: 'no-reply@webmatictechnology.com',
              SMTP_PASS: 'secret-pass',
              EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
              FRONTEND_URL: badProdUrl,
            }).error?.message,
          ).toContain('non-localhost');
        }

        const devWithLocalhost = envValidationSchema.validate({
          ...baseValidEnv,
          NODE_ENV: 'development',
          FRONTEND_URL: 'http://localhost:3001',
        });
        expect(devWithLocalhost.error).toBeUndefined();

        process.env = {
          ...baseValidEnv,
          NODE_ENV: 'production',
          FRONTEND_URL: 'https://hrms.webmatictechnology.com///',
        } as unknown as NodeJS.ProcessEnv;
        expect(configuration().app.frontendUrl).toBe(
          'https://hrms.webmatictechnology.com',
        );

        delete process.env.FRONTEND_URL;
        process.env.APP_BASE_URL = 'https://portal.webmatictechnology.com/';
        expect(configuration().app.frontendUrl).toBe(
          'https://portal.webmatictechnology.com',
        );

        delete process.env.APP_BASE_URL;
        expect(configuration().app.frontendUrl).toBeUndefined();
      } finally {
        process.env = { ...origEnv };
      }
    });
  });

  describe('P1-6: Production COOKIE_SECURE, TRUST_PROXY, and SWAGGER_ENABLED consistency', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('defaults COOKIE_SECURE=false, trustProxy=false, SWAGGER_ENABLED=true in development when omitted', () => {
      const devEnv = { ...baseValidEnv, NODE_ENV: 'development' };
      const devValidation = envValidationSchema.validate(devEnv);
      expect(devValidation.error).toBeUndefined();
      const validated = devValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(false);
      expect(validated.TRUST_PROXY).toBe('');
      expect(validated.TRUSTED_PROXY_IPS).toBe('');
      expect(validated.SWAGGER_ENABLED).toBe(true);

      process.env = { ...devEnv } as unknown as NodeJS.ProcessEnv;
      delete process.env.COOKIE_SECURE;
      delete process.env.TRUST_PROXY;
      delete process.env.TRUSTED_PROXY_IPS;
      delete process.env.SWAGGER_ENABLED;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(false);
      expect(loaded.app.trustProxy).toBe(false);
      expect(loaded.app.swaggerEnabled).toBe(true);
    });

    it('defaults COOKIE_SECURE=true, trustProxy=false, SWAGGER_ENABLED=false in production when omitted', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        APP_BASE_URL: 'https://crm.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
      };
      const prodValidation = envValidationSchema.validate(prodEnv);
      expect(prodValidation.error).toBeUndefined();
      const validated = prodValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(true);
      expect(validated.TRUST_PROXY).toBe('');
      expect(validated.TRUSTED_PROXY_IPS).toBe('');
      expect(validated.SWAGGER_ENABLED).toBe(false);

      process.env = { ...prodEnv } as unknown as NodeJS.ProcessEnv;
      delete process.env.COOKIE_SECURE;
      delete process.env.TRUST_PROXY;
      delete process.env.TRUSTED_PROXY_IPS;
      delete process.env.SWAGGER_ENABLED;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(true);
      expect(loaded.app.trustProxy).toBe(false);
      expect(loaded.app.swaggerEnabled).toBe(false);
    });

    it('honors strict TRUST_PROXY / TRUSTED_PROXY_IPS values and rejects unsafe or invalid ones', () => {
      const explicitProd = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        APP_BASE_URL: 'https://crm.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
        COOKIE_SECURE: 'false',
        TRUST_PROXY: 'loopback',
        TRUSTED_PROXY_IPS: '10.0.0.5, 172.16.0.0/12',
        SWAGGER_ENABLED: 'true',
      };
      const explicitValidation = envValidationSchema.validate(explicitProd);
      expect(explicitValidation.error).toBeUndefined();
      const validated = explicitValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(false);
      expect(validated.TRUST_PROXY).toBe('loopback');
      expect(validated.TRUSTED_PROXY_IPS).toBe('10.0.0.5, 172.16.0.0/12');
      expect(validated.SWAGGER_ENABLED).toBe(true);

      process.env = { ...explicitProd } as unknown as NodeJS.ProcessEnv;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(false);
      expect(loaded.app.trustProxy).toEqual([
        'loopback',
        '10.0.0.5',
        '172.16.0.0/12',
      ]);
      expect(loaded.app.swaggerEnabled).toBe(true);

      process.env = {
        ...baseValidEnv,
        TRUSTED_PROXY_IPS: '10.1.0.0/16',
      } as unknown as NodeJS.ProcessEnv;
      delete process.env.TRUST_PROXY;
      expect(envValidationSchema.validate(process.env).error).toBeUndefined();
      expect(configuration().app.trustProxy).toEqual(['10.1.0.0/16']);

      // Reject blind trust ("true"), numeric hop counts ("1", 1, -1), invalid CIDR, and contradiction
      expect(
        envValidationSchema.validate({ ...baseValidEnv, TRUST_PROXY: -1 })
          .error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({ ...baseValidEnv, TRUST_PROXY: '1' })
          .error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({ ...baseValidEnv, TRUST_PROXY: 'true' })
          .error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          TRUSTED_PROXY_IPS: 'not-an-ip',
        }).error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          TRUST_PROXY: 'false',
          TRUSTED_PROXY_IPS: '10.0.0.5',
        }).error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          COOKIE_SECURE: 'not-a-bool',
        }).error,
      ).toBeDefined();
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          SWAGGER_ENABLED: 'not-a-bool',
        }).error,
      ).toBeDefined();
    });

    it('gates Swagger strictly via shouldEnableSwagger helper', () => {
      expect(
        shouldEnableSwagger(
          new ConfigService({
            app: { nodeEnv: 'production', swaggerEnabled: false },
          }),
        ),
      ).toBe(false);
      expect(
        shouldEnableSwagger(
          new ConfigService({ app: { nodeEnv: 'production' } }),
        ),
      ).toBe(false);
      expect(
        shouldEnableSwagger(
          new ConfigService({
            app: { nodeEnv: 'production', swaggerEnabled: true },
          }),
        ),
      ).toBe(true);
      expect(
        shouldEnableSwagger(
          new ConfigService({
            app: { nodeEnv: 'development', swaggerEnabled: true },
          }),
        ),
      ).toBe(true);
      expect(
        shouldEnableSwagger(
          new ConfigService({
            app: { nodeEnv: 'development', swaggerEnabled: false },
          }),
        ),
      ).toBe(false);
    });
  });

  describe('CORS_ORIGIN and CORS_DEV_ORIGINS allowlist validation', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('allows primary CORS_ORIGIN plus CORS_DEV_ORIGINS in development', () => {
      const devEnv = {
        ...baseValidEnv,
        NODE_ENV: 'development',
        CORS_ORIGIN: 'http://localhost:3001',
        CORS_DEV_ORIGINS: 'http://192.168.1.5:3001',
      };

      const validation = envValidationSchema.validate(devEnv);
      expect(validation.error).toBeUndefined();

      process.env = { ...devEnv } as unknown as NodeJS.ProcessEnv;
      const loaded = configuration();
      expect(loaded.app.corsOrigin).toBe('http://localhost:3001');
      expect(loaded.app.corsAllowedOrigins).toEqual([
        'http://localhost:3001',
        'http://192.168.1.5:3001',
      ]);
    });

    it('supports multiple exact HTTP/HTTPS origins and ignores CORS_DEV_ORIGINS in production', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        CORS_ORIGIN: 'https://app.company.com, https://admin.company.com',
        CORS_DEV_ORIGINS: 'http://192.168.1.5:3001',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        FRONTEND_URL: 'https://app.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
      };

      const validation = envValidationSchema.validate(prodEnv);
      expect(validation.error).toBeUndefined();

      process.env = { ...prodEnv } as unknown as NodeJS.ProcessEnv;
      const loaded = configuration();
      expect(loaded.app.corsOrigin).toBe('https://app.company.com');
      expect(loaded.app.corsAllowedOrigins).toEqual([
        'https://app.company.com',
        'https://admin.company.com',
      ]);
    });

    it('rejects wildcards, malformed URLs, paths, and unsupported protocols', () => {
      for (const badOrigin of [
        '*',
        'https://*.company.com',
        'not-a-url',
        'http://localhost:3001/',
        'http://localhost:3001/login',
        'ws://localhost:3001',
        'ftp://localhost:3001',
      ]) {
        expect(
          envValidationSchema.validate({
            ...baseValidEnv,
            CORS_ORIGIN: badOrigin,
          }).error,
        ).toBeDefined();

        expect(
          envValidationSchema.validate({
            ...baseValidEnv,
            CORS_DEV_ORIGINS: badOrigin,
          }).error,
        ).toBeDefined();
      }
    });
  });

  describe('Development-only ATTENDANCE_IP_SIMULATION_ENABLED & ATTENDANCE_SIMULATED_IP', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('defaults ATTENDANCE_IP_SIMULATION_ENABLED=false across environments', () => {
      const devResult = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'development',
      });
      expect(devResult.error).toBeUndefined();

      process.env = {
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv;
      delete process.env.ATTENDANCE_IP_SIMULATION_ENABLED;
      expect(configuration().attendance).toEqual({
        ipSimulationEnabled: false,
        simulatedIp: null,
        absenceFinalizationCronEnabled: false,
      });
    });

    it('requires explicit valid ATTENDANCE_SIMULATED_IP when simulation is enabled in development without hidden default IP fallback', () => {
      const missingSimIpEnv = {
        ...baseValidEnv,
        NODE_ENV: 'development',
        ATTENDANCE_IP_SIMULATION_ENABLED: 'true',
      };
      expect(
        envValidationSchema.validate(missingSimIpEnv).error?.message,
      ).toContain('ATTENDANCE_SIMULATED_IP');

      expect(
        envValidationSchema.validate({
          ...missingSimIpEnv,
          ATTENDANCE_SIMULATED_IP: '',
        }).error?.message,
      ).toContain('ATTENDANCE_SIMULATED_IP');

      process.env = { ...missingSimIpEnv } as unknown as NodeJS.ProcessEnv;
      delete process.env.ATTENDANCE_SIMULATED_IP;
      expect(configuration().attendance).toEqual({
        ipSimulationEnabled: true,
        simulatedIp: null,
        absenceFinalizationCronEnabled: false,
      });

      const explicitSimEnv = {
        ...missingSimIpEnv,
        ATTENDANCE_SIMULATED_IP: '198.51.100.40',
      };
      expect(
        envValidationSchema.validate(explicitSimEnv).error,
      ).toBeUndefined();

      process.env = { ...explicitSimEnv } as unknown as NodeJS.ProcessEnv;
      expect(configuration().attendance).toEqual({
        ipSimulationEnabled: true,
        simulatedIp: '198.51.100.40',
        absenceFinalizationCronEnabled: false,
      });

      process.env.ATTENDANCE_SIMULATED_IP = '::ffff:198.51.100.41';
      expect(configuration().attendance).toEqual({
        ipSimulationEnabled: true,
        simulatedIp: '198.51.100.41',
        absenceFinalizationCronEnabled: false,
      });
    });

    it('rejects startup validation outside development and forces false at runtime', () => {
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          NODE_ENV: 'production',
          SMTP_HOST: 'smtp.sendgrid.net',
          SMTP_USER: 'apikey',
          SMTP_PASS: 'SG.valid',
          APP_BASE_URL: 'https://crm.company.com',
          EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
          ATTENDANCE_IP_SIMULATION_ENABLED: 'true',
        }).error?.message,
      ).toContain('cannot be enabled outside development');

      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          NODE_ENV: 'test',
          ATTENDANCE_IP_SIMULATION_ENABLED: 'true',
        }).error?.message,
      ).toContain('cannot be enabled outside development');

      process.env = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        ATTENDANCE_IP_SIMULATION_ENABLED: 'true',
        ATTENDANCE_SIMULATED_IP: '122.161.64.85',
      } as unknown as NodeJS.ProcessEnv;
      expect(configuration().attendance).toEqual({
        ipSimulationEnabled: false,
        simulatedIp: null,
        absenceFinalizationCronEnabled: true,
      });
    });

    it('rejects invalid ATTENDANCE_SIMULATED_IP values', () => {
      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          NODE_ENV: 'development',
          ATTENDANCE_IP_SIMULATION_ENABLED: 'true',
          ATTENDANCE_SIMULATED_IP: 'not-an-ip',
        }).error?.message,
      ).toContain('ATTENDANCE_SIMULATED_IP');
    });
  });

  describe('ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('defaults to false in development and test, and true in production', () => {
      const devValidated = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'development',
      });
      expect(devValidated.error).toBeUndefined();
      expect(
        (devValidated.value as Record<string, unknown>)
          .ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
      ).toBe(false);

      const testValidated = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'test',
      });
      expect(testValidated.error).toBeUndefined();
      expect(
        (testValidated.value as Record<string, unknown>)
          .ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
      ).toBe(false);

      const prodValidated = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        APP_BASE_URL: 'https://crm.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
      });
      expect(prodValidated.error).toBeUndefined();
      expect(
        (prodValidated.value as Record<string, unknown>)
          .ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
      ).toBe(true);

      process.env = {
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv;
      delete process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED;
      expect(configuration().attendance.absenceFinalizationCronEnabled).toBe(
        false,
      );

      process.env.NODE_ENV = 'test';
      expect(configuration().attendance.absenceFinalizationCronEnabled).toBe(
        false,
      );

      process.env.NODE_ENV = 'production';
      expect(configuration().attendance.absenceFinalizationCronEnabled).toBe(
        true,
      );
    });

    it('honors explicit boolean overrides and rejects non-boolean values', () => {
      const devOverride = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'development',
        ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: 'true',
      });
      expect(devOverride.error).toBeUndefined();
      expect(
        (devOverride.value as Record<string, unknown>)
          .ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
      ).toBe(true);

      const prodOverride = envValidationSchema.validate({
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        APP_BASE_URL: 'https://crm.company.com',
        EMAIL_WEBHOOK_SECRET: 'c'.repeat(32),
        ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: 'false',
      });
      expect(prodOverride.error).toBeUndefined();
      expect(
        (prodOverride.value as Record<string, unknown>)
          .ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
      ).toBe(false);

      expect(
        envValidationSchema.validate({
          ...baseValidEnv,
          NODE_ENV: 'development',
          ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: 'not-a-boolean',
        }).error?.message,
      ).toContain('ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED');

      process.env = {
        ...baseValidEnv,
        NODE_ENV: 'development',
        ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: 'true',
      } as unknown as NodeJS.ProcessEnv;
      expect(configuration().attendance.absenceFinalizationCronEnabled).toBe(
        true,
      );

      process.env = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: 'false',
      } as unknown as NodeJS.ProcessEnv;
      expect(configuration().attendance.absenceFinalizationCronEnabled).toBe(
        false,
      );
    });
  });
});
