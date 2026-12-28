import {
  normalizeClientIp,
  parseTrustedProxyConfig,
} from '../common/utils/ip-validation.util';
import { resolveCorsOriginConfig } from '../common/utils/cors-origin.util';
import { normalizeFrontendBaseUrl } from '../common/utils/frontend-url.util';

function parseBooleanEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

function parsePortEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

export default () => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';
  const corsConfig = resolveCorsOriginConfig({
    nodeEnv,
    corsOriginRaw: process.env.CORS_ORIGIN,
    corsDevOriginsRaw: process.env.CORS_DEV_ORIGINS,
  });

  const isDevelopment = nodeEnv === 'development';
  const ipSimulationRequested = parseBooleanEnv(
    process.env.ATTENDANCE_IP_SIMULATION_ENABLED,
    false,
  );
  const ipSimulationEnabled = isDevelopment && ipSimulationRequested;
  const simulatedIp = ipSimulationEnabled
    ? normalizeClientIp(process.env.ATTENDANCE_SIMULATED_IP?.trim())
    : null;

  return {
    app: {
      nodeEnv,
      port: Number(process.env.PORT ?? 3000),
      frontendUrl:
        normalizeFrontendBaseUrl(process.env.FRONTEND_URL) ??
        normalizeFrontendBaseUrl(process.env.APP_BASE_URL) ??
        undefined,
      corsOrigin: corsConfig.primaryOrigin,
      corsAllowedOrigins: corsConfig.allowedOrigins,
      trustProxy: parseTrustedProxyConfig(
        process.env.TRUST_PROXY,
        process.env.TRUSTED_PROXY_IPS,
      ),
      swaggerEnabled: parseBooleanEnv(
        process.env.SWAGGER_ENABLED,
        !isProduction,
      ),
    },

    attendance: {
      ipSimulationEnabled,
      simulatedIp,
      absenceFinalizationCronEnabled: parseBooleanEnv(
        process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED,
        isProduction,
      ),
    },

    database: {
      mongodbUri: process.env.MONGODB_URI,
    },

    superAdmin: {
      email: process.env.SUPER_ADMIN_EMAIL,
      password: process.env.SUPER_ADMIN_PASSWORD,
    },

    redis: {
      url: process.env.REDIS_URL,
      keyHmacSecret: process.env.REDIS_KEY_HMAC_SECRET,
    },

    jwt: {
      secret: process.env.JWT_SECRET,
      accessTokenExpiresIn: process.env.JWT_ACCESS_TOKEN_EXPIRES_IN ?? '15m',
      refreshTokenExpiresIn: process.env.JWT_REFRESH_TOKEN_EXPIRES_IN ?? '7d',
      algorithm: 'HS256',
    },

    cookie: {
      domain: process.env.COOKIE_DOMAIN || undefined,
      secure: parseBooleanEnv(process.env.COOKIE_SECURE, isProduction),
    },

    storage: {
      region: process.env.AWS_REGION || 'ap-south-1',
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      bucketName: process.env.AWS_S3_BUCKET_NAME,
    },

    smtp: {
      host: process.env.SMTP_HOST?.trim() || undefined,
      port: parsePortEnv(process.env.SMTP_PORT, 587),
      user: process.env.SMTP_USER?.trim() || undefined,
      pass: process.env.SMTP_PASS?.trim() || undefined,
      from: process.env.SMTP_FROM?.trim() || undefined,
    },

    quotations: {
      emailWebhookSecret:
        process.env.QUOTATION_EMAIL_WEBHOOK_SECRET?.trim() || '',
    },
  };
};
