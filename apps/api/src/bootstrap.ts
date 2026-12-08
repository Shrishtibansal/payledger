import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { ApiErrorFilter } from './common/errors/error.filter';
import { createValidationPipe } from './common/validation';
import { jsonBody } from './common/json-body';
import { AppConfig } from './config/env';
import { DataSource } from 'typeorm';
import { apiRequestLogger } from './api-logs/api-request-log.middleware';
import { httpMetrics } from './metrics/http-metrics.middleware';
import { MetricsService } from './metrics/metrics.service';

/**
 * Everything that configures the HTTP app lives here, so the real server and the integration
 * tests run exactly the same pipeline (filters, validation, body limits, headers).
 */
export function configureApp(app: INestApplication, config: AppConfig): void {
  app.useLogger(app.get(Logger));
  app.use(httpMetrics(app.get(MetricsService)));
  app.use(helmet());
  app.use(jsonBody('100kb'));
  app.use('/v1', apiRequestLogger(app.get(DataSource)));
  app.enableCors({
    origin: config.dashboardOrigin,
    exposedHeaders: ['X-Request-Id', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'Retry-After'],
  });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();

  const swagger = new DocumentBuilder()
    .setTitle('PayLedger API')
    .setDescription(
      'TEST MODE: no real money moves. A Stripe-style payments API built on a double-entry ledger.',
    )
    .setVersion('1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', description: 'sk_test_... API key' },
      'api-key',
    )
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'Dashboard JWT' }, 'dashboard')
    .build();
  SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, swagger));
}
