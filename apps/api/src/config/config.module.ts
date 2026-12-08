import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, loadConfig } from './env';

/** Provides the validated AppConfig everywhere under the APP_CONFIG token. */
@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
