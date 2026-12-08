import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { loadEnvFile } from './config/load-env-file';
import { JobScheduler } from './jobs/job-scheduler.service';

/**
 * The background worker process (Sections 4 and 9): webhook delivery, payout settlement,
 * cleanups, stuck-payment recovery and reconciliation. Several workers may run at once:
 * SKIP LOCKED and advisory locks keep them from doing the same work twice.
 */
async function main(): Promise<void> {
  loadEnvFile();
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks(); // SIGTERM: let running jobs finish, then close the pool
  app.get(JobScheduler).start();
}

void main();
