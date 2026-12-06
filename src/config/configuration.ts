function parseBooleanEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

function parseNonNegativeIntEnv(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export default () => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';

  return {
    app: {
      nodeEnv,
      port: Number(process.env.PORT ?? 3000),
      corsOrigin: process.env.CORS_ORIGIN,
      trustProxy: parseNonNegativeIntEnv(process.env.TRUST_PROXY, 0),
      swaggerEnabled: parseBooleanEnv(
        process.env.SWAGGER_ENABLED,
        !isProduction,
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
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      from: process.env.SMTP_FROM,
    },
  };
};
