import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { APP_CONFIG, AppConfig, loadConfig } from '../../src/config/env';
import { useTestEnv } from './test-env';

/** Boots the real application (same pipes, filters, limits) against the test database. */
export async function createTestApp(overrides: Partial<AppConfig> = {}): Promise<INestApplication> {
  useTestEnv();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ ...loadConfig(), ...overrides })
    .compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app, app.get<AppConfig>(APP_CONFIG));
  await app.init();
  return app;
}
