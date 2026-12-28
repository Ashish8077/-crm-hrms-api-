import * as Joi from 'joi';
import {
  normalizeClientIp,
  parseTrustedProxyConfig,
} from '../common/utils/ip-validation.util';
import { parseExactOriginList } from '../common/utils/cors-origin.util';
import {
  isLoopbackFrontendUrl,
  normalizeFrontendBaseUrl,
} from '../common/utils/frontend-url.util';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  MONGODB_URI: Joi.string().uri().required(),
  CORS_ORIGIN: Joi.string()
    .required()
    .custom((value: string, helpers) => {
      try {
        parseExactOriginList(value, {
          allowEmpty: false,
          fieldName: 'CORS_ORIGIN',
        });
        return value;
      } catch (error) {
        return helpers.message({
          custom:
            error instanceof Error
              ? error.message
              : 'Invalid CORS_ORIGIN configuration.',
        });
      }
    }),
  CORS_DEV_ORIGINS: Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      try {
        parseExactOriginList(value, {
          allowEmpty: true,
          fieldName: 'CORS_DEV_ORIGINS',
        });
        return value;
      } catch (error) {
        return helpers.message({
          custom:
            error instanceof Error
              ? error.message
              : 'Invalid CORS_DEV_ORIGINS configuration.',
        });
      }
    }),
  SUPER_ADMIN_EMAIL: Joi.string().email().required(),
  SUPER_ADMIN_PASSWORD: Joi.string().min(8).required(),
  REDIS_URL: Joi.string().uri().required(),
  REDIS_KEY_HMAC_SECRET: Joi.string().min(32).required(),
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_TOKEN_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_TOKEN_EXPIRES_IN: Joi.string().default('7d'),
  COOKIE_DOMAIN: Joi.string().optional().allow(''),
  COOKIE_SECURE: Joi.boolean().when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().default(true),
    otherwise: Joi.boolean().default(false),
  }),
  TRUST_PROXY: Joi.alternatives()
    .try(Joi.string().allow(''), Joi.boolean(), Joi.number())
    .default(''),
  TRUSTED_PROXY_IPS: Joi.string().allow('').default(''),
  SWAGGER_ENABLED: Joi.boolean().when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().default(false),
    otherwise: Joi.boolean().default(true),
  }),
  AWS_REGION: Joi.string().default('ap-south-1'),
  AWS_ACCESS_KEY_ID: Joi.string().required(),
  AWS_SECRET_ACCESS_KEY: Joi.string().required(),
  AWS_S3_BUCKET_NAME: Joi.string().required(),
  SMTP_HOST: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  SMTP_PORT: Joi.number().port().default(587),
  SMTP_USER: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  SMTP_PASS: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  SMTP_FROM: Joi.string().optional().allow(''),
  FRONTEND_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional()
    .allow(''),
  APP_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional()
    .allow(''),
  EMAIL_WEBHOOK_SECRET: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(16).required(),
    otherwise: Joi.string().optional().allow(''),
  }),
  APP_NAME: Joi.string().optional().allow(''),
  ATTENDANCE_IP_SIMULATION_ENABLED: Joi.boolean().default(false),
  ATTENDANCE_SIMULATED_IP: Joi.string().allow('').default(''),
  ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED: Joi.boolean().when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().default(true),
    otherwise: Joi.boolean().default(false),
  }),
  QUOTATION_EMAIL_WEBHOOK_SECRET: Joi.string()
    .allow('')
    .optional()
    .custom((value: string, helpers) => {
      if (value && value.trim().length > 0 && value.trim().length < 16) {
        return helpers.message({
          custom:
            'QUOTATION_EMAIL_WEBHOOK_SECRET must be at least 16 characters when provided.',
        });
      }
      return value;
    }),
}).custom(
  (
    value: {
      NODE_ENV?: string;
      TRUST_PROXY?: unknown;
      TRUSTED_PROXY_IPS?: unknown;
      FRONTEND_URL?: string;
      APP_BASE_URL?: string;
      ATTENDANCE_IP_SIMULATION_ENABLED?: boolean;
      ATTENDANCE_SIMULATED_IP?: string;
    },
    helpers,
  ) => {
    const frontendUrlRaw = value.FRONTEND_URL?.trim() ?? '';
    const appBaseUrlRaw = value.APP_BASE_URL?.trim() ?? '';

    if (value.NODE_ENV === 'production' && !frontendUrlRaw && !appBaseUrlRaw) {
      return helpers.message({
        custom:
          'Either FRONTEND_URL or APP_BASE_URL must be configured when NODE_ENV=production.',
      });
    }

    if (value.NODE_ENV === 'production') {
      if (frontendUrlRaw) {
        const normalizedFrontend = normalizeFrontendBaseUrl(frontendUrlRaw);
        if (!normalizedFrontend || isLoopbackFrontendUrl(normalizedFrontend)) {
          return helpers.message({
            custom:
              'FRONTEND_URL must be a non-localhost HTTP/HTTPS base URL when NODE_ENV=production.',
          });
        }
      }

      if (appBaseUrlRaw) {
        const normalizedAppBase = normalizeFrontendBaseUrl(appBaseUrlRaw);
        if (!normalizedAppBase || isLoopbackFrontendUrl(normalizedAppBase)) {
          return helpers.message({
            custom:
              'APP_BASE_URL must be a non-localhost HTTP/HTTPS base URL when NODE_ENV=production.',
          });
        }
      }
    }
    try {
      parseTrustedProxyConfig(value.TRUST_PROXY, value.TRUSTED_PROXY_IPS);
    } catch (error) {
      return helpers.message({
        custom:
          error instanceof Error
            ? error.message
            : 'Invalid trusted proxy configuration.',
      });
    }

    if (
      value.ATTENDANCE_IP_SIMULATION_ENABLED === true &&
      value.NODE_ENV !== 'development'
    ) {
      return helpers.message({
        custom:
          'ATTENDANCE_IP_SIMULATION_ENABLED cannot be enabled outside development (NODE_ENV=development).',
      });
    }

    const simulatedIpRaw = value.ATTENDANCE_SIMULATED_IP?.trim() ?? '';
    if (
      value.ATTENDANCE_IP_SIMULATION_ENABLED === true &&
      !normalizeClientIp(simulatedIpRaw)
    ) {
      return helpers.message({
        custom:
          'ATTENDANCE_SIMULATED_IP must be a valid non-empty IPv4 or IPv6 address when ATTENDANCE_IP_SIMULATION_ENABLED=true.',
      });
    }
    if (simulatedIpRaw !== '' && !normalizeClientIp(simulatedIpRaw)) {
      return helpers.message({
        custom:
          'ATTENDANCE_SIMULATED_IP must be a valid IPv4 or IPv6 address when provided.',
      });
    }

    return value;
  },
);
