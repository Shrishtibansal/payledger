import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AccountController } from '../account/account.controller';
import { ApiAuthGuard } from '../api-keys/api-auth.guard';
import { ApiKeysController } from '../api-keys/api-keys.controller';
import { ApiKeysService } from '../api-keys/api-keys.service';
import { ApiLogsController } from '../api-logs/api-logs.controller';
import { APP_CONFIG, AppConfig } from '../config/env';
import { AuthController } from './auth.controller';
import { ACCESS_TOKEN_TTL_SECONDS, AuthService } from './auth.service';
import { AdminGuard, DashboardAuthGuard } from './dashboard-auth.guard';

/**
 * Merchants, dashboard login, API keys and the guards every other module uses.
 * Global so feature modules can put @UseGuards(ApiAuthGuard) on controllers without importing it.
 * ApiAuthGuard is a single instance, so the in-memory rate-limit counters are shared by all routes.
 */
@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        secret: config.jwtSecret,
        signOptions: { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_TTL_SECONDS },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController, ApiKeysController, ApiLogsController, AccountController],
  providers: [AuthService, ApiKeysService, ApiAuthGuard, DashboardAuthGuard, AdminGuard],
  exports: [JwtModule, ApiAuthGuard, DashboardAuthGuard, AdminGuard],
})
export class AuthModule {}
