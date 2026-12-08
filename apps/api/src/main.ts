import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { APP_CONFIG, AppConfig } from './config/env';
import { loadEnvFile } from './config/load-env-file';
import { JobScheduler } from './jobs/job-scheduler.service';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // bodyParser off: configureApp installs its own JSON parser with a 100 KB limit.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  await app.listen(config.port);
  // Small deployments (one free-tier instance) run the jobs inside the API process.
  if (config.workerMode === 'embedded') app.get(JobScheduler).start();
}

void bootstrap();
