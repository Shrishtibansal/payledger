import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AdminGuard, DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { actorOf, Auth, AuthContext, Meta, RequestMeta } from '../common/auth/auth-context';
import { LedgerService } from '../ledger/ledger.service';
import { ReconciliationService } from '../reconciliation/reconciliation.service';

/** Platform-wide views for role=admin (Section 7). */
@ApiTags('Admin')
@ApiBearerAuth('dashboard')
@UseGuards(DashboardAuthGuard, AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly reconciliation: ReconciliationService,
    private readonly audit: AuditService,
  ) {}

  @Get('trial-balance')
  async trialBalance() {
    const rows = await this.ledger.trialBalance(this.dataSource.manager);
    return {
      object: 'trial_balance' as const,
      currencies: rows.map((t) => ({
        currency: t.currency,
        debits: Number(t.debits),
        credits: Number(t.credits),
        balances: Object.fromEntries(Object.entries(t.balances).map(([k, v]) => [k, Number(v)])),
        debits_equal_credits: t.debitsEqualCredits,
        equation_holds: t.equationHolds,
      })),
    };
  }

  @Post('reconciliation/run')
  @HttpCode(200)
  async run(@Auth() auth: AuthContext, @Meta() meta: RequestMeta) {
    const run = await this.reconciliation.run(actorOf(auth));
    await this.audit.record({
      merchantId: auth.merchantId,
      actor: actorOf(auth),
      action: 'reconciliation.run',
      entityType: 'reconciliation_run',
      entityId: run.id,
      meta,
    });
    return run;
  }

  @Get('reconciliation/runs')
  async runs() {
    return { object: 'list' as const, data: await this.reconciliation.list(), has_more: false };
  }
}
