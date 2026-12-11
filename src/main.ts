import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  HttpStatus,
  Logger,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { RequestIdInterceptor } from './common/interceptors/request-id.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { setupSwagger, shouldEnableSwagger } from './config/swagger.config';
import cookieParser from 'cookie-parser';
import { ValidationError } from 'class-validator';
import { AppError } from './common/errors/app-error';
import { ErrorCode } from './common/errors/error-codes';
import { mapValidationErrors } from './common/validation/validation-error.mapper';
import type { ExpressTrustProxySetting } from './common/utils/ip-validation.util';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.enableShutdownHooks();

  app.use(helmet());

  const configService = app.get(ConfigService);

  const trustProxy =
    configService.getOrThrow<ExpressTrustProxySetting>('app.trustProxy');
  // Always set Express 'trust proxy' explicitly (false disables forwarding headers;
  // string[] restricts trust to loopback and/or configured proxy IPs/CIDRs).
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
  app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);

  app.setGlobalPrefix('api');

  app.enableVersioning({
    type: VersioningType.URI,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors: ValidationError[]) => {
        const details = mapValidationErrors(errors);
        return new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Request validation failed',
          HttpStatus.BAD_REQUEST,
          details,
        );
      },
    }),
  );

  app.use(cookieParser());

  app.enableCors({
    origin: configService.getOrThrow<string[]>('app.corsAllowedOrigins'),
    credentials: true,
  });

  app.useGlobalInterceptors(
    new RequestIdInterceptor(),
    new LoggingInterceptor(),
  );

  app.useGlobalFilters(new GlobalExceptionFilter());

  if (shouldEnableSwagger(configService)) {
    setupSwagger(app);
  }

  const port = configService.getOrThrow<number>('app.port');
  await app.listen(port);
  console.log(`Application is running on: http://localhost:${port}`);
}
bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');

  logger.error(
    'Application failed to start',
    error instanceof Error ? error.stack : String(error),
  );

  process.exit(1);
});
