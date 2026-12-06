import { envValidationSchema } from './env.validation';
import configuration from './configuration';
import { shouldEnableSwagger } from './swagger.config';
import { ConfigService } from '@nestjs/config';

interface ValidatedEnv {
  NODE_ENV: string;
  COOKIE_SECURE?: boolean;
  TRUST_PROXY?: number;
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
  });

  describe('P1-6: Production COOKIE_SECURE, TRUST_PROXY, and SWAGGER_ENABLED consistency', () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('defaults COOKIE_SECURE=false, TRUST_PROXY=0, SWAGGER_ENABLED=true in development when omitted', () => {
      const devEnv = { ...baseValidEnv, NODE_ENV: 'development' };
      const devValidation = envValidationSchema.validate(devEnv);
      expect(devValidation.error).toBeUndefined();
      const validated = devValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(false);
      expect(validated.TRUST_PROXY).toBe(0);
      expect(validated.SWAGGER_ENABLED).toBe(true);

      process.env = { ...devEnv } as unknown as NodeJS.ProcessEnv;
      delete process.env.COOKIE_SECURE;
      delete process.env.TRUST_PROXY;
      delete process.env.SWAGGER_ENABLED;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(false);
      expect(loaded.app.trustProxy).toBe(0);
      expect(loaded.app.swaggerEnabled).toBe(true);
    });

    it('defaults COOKIE_SECURE=true, TRUST_PROXY=0, SWAGGER_ENABLED=false in production when omitted', () => {
      const prodEnv = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
      };
      const prodValidation = envValidationSchema.validate(prodEnv);
      expect(prodValidation.error).toBeUndefined();
      const validated = prodValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(true);
      expect(validated.TRUST_PROXY).toBe(0);
      expect(validated.SWAGGER_ENABLED).toBe(false);

      process.env = { ...prodEnv } as unknown as NodeJS.ProcessEnv;
      delete process.env.COOKIE_SECURE;
      delete process.env.TRUST_PROXY;
      delete process.env.SWAGGER_ENABLED;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(true);
      expect(loaded.app.trustProxy).toBe(0);
      expect(loaded.app.swaggerEnabled).toBe(false);
    });

    it('honors explicit COOKIE_SECURE, TRUST_PROXY, and SWAGGER_ENABLED values and rejects invalid ones', () => {
      const explicitProd = {
        ...baseValidEnv,
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.sendgrid.net',
        SMTP_USER: 'apikey',
        SMTP_PASS: 'SG.valid',
        COOKIE_SECURE: 'false',
        TRUST_PROXY: '1',
        SWAGGER_ENABLED: 'true',
      };
      const explicitValidation = envValidationSchema.validate(explicitProd);
      expect(explicitValidation.error).toBeUndefined();
      const validated = explicitValidation.value as ValidatedEnv;
      expect(validated.COOKIE_SECURE).toBe(false);
      expect(validated.TRUST_PROXY).toBe(1);
      expect(validated.SWAGGER_ENABLED).toBe(true);

      process.env = { ...explicitProd } as unknown as NodeJS.ProcessEnv;
      const loaded = configuration();
      expect(loaded.cookie.secure).toBe(false);
      expect(loaded.app.trustProxy).toBe(1);
      expect(loaded.app.swaggerEnabled).toBe(true);

      expect(
        envValidationSchema.validate({ ...baseValidEnv, TRUST_PROXY: -1 })
          .error,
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
});
