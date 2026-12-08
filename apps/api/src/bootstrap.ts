import { INestApplication } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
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
import { buildOpenApiDocument } from './openapi';

/**
 * Everything that configures the HTTP app lives here, so the real server and the integration
 * tests run exactly the same pipeline (filters, validation, body limits, headers).
 */
export function configureApp(app: INestApplication, config: AppConfig): void {
  app.useLogger(app.get(Logger));
  // Behind nginx or a platform router, trust exactly that many hops for X-Forwarded-For, so audit
  // logs record the client's IP. Never "true": a client could then spoof its address.
  if (config.trustProxyHops > 0) {
    app.getHttpAdapter().getInstance().set('trust proxy', config.trustProxyHops);
  }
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

  SwaggerModule.setup('docs', app, () => buildOpenApiDocument(app));
}
