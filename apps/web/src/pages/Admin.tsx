import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageHeader } from '../components/ui';
import { api, ApiError, List } from '../lib/api';
import { dateTime, money } from '../lib/format';
import type { ReconciliationRun } from '../lib/types';
import { useApi } from '../lib/useApi';

interface TrialBalance {
  currencies: {
    currency: string;
    debits: number;
    credits: number;
    balances: Record<string, number>;
    debits_equal_credits: boolean;
    equation_holds: boolean;
  }[];
}

export function Admin() {
  const trial = useApi<TrialBalance>('/admin/trial-balance');
  const runs = useApi<List<ReconciliationRun>>('/admin/reconciliation/runs');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function runNow() {
    setBusy(true);
    setError(null);
    try {
      await api('/admin/reconciliation/run', { method: 'POST' });
      runs.reload();
      trial.reload();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Admin"
        subtitle="Platform-wide books. Visible to admins only."
        actions={
          <Button onClick={runNow} disabled={busy}>
            {busy ? 'Running…' : 'Run reconciliation now'}
          </Button>
        }
      />
      <ErrorBox error={error ?? trial.error ?? runs.error} />
      <div className="space-y-6">
        <Card title="Trial balance">
          {trial.loading && !trial.data ? (
            <Loading />
          ) : !trial.data?.currencies.length ? (
            <Empty>The ledger is empty.</Empty>
          ) : (
            <div className="grid gap-4 md:grid-cols-3">
              {trial.data.currencies.map((t) => (
                <div key={t.currency} className="rounded-lg bg-slate-50 p-4 text-sm">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-semibold">{t.currency.toUpperCase()}</span>
                    <Badge
                      value={t.debits_equal_credits && t.equation_holds ? 'passed' : 'failed'}
                      label={t.debits_equal_credits && t.equation_holds ? 'balanced' : 'unbalanced'}
                    />
                  </div>
                  <Row label="Total debits" value={money(t.debits, t.currency)} />
                  <Row label="Total credits" value={money(t.credits, t.currency)} />
                  <div className="my-2 border-t border-slate-200" />
                  {Object.entries(t.balances)
                    .filter(([, v]) => v !== 0)
                    .map(([type, v]) => (
                      <Row key={type} label={type} value={money(v, t.currency)} />
                    ))}
                  <p className="mt-2 text-xs text-slate-500">
                    assets + expenses = liabilities + revenue + equity
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card title="Reconciliation runs">
          {!runs.data?.data.length ? (
            <Empty>No runs yet. The worker runs one daily; or run one now.</Empty>
          ) : (
            <div className="space-y-4">
              {runs.data.data.map((run) => (
                <details
                  key={run.id}
                  className="rounded-lg border border-slate-200"
                  open={run === runs.data!.data[0]}
                >
                  <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm">
                    <span>
                      {dateTime(Date.parse(run.finished_at) / 1000)} ·{' '}
                      <span className="text-slate-500">{run.triggered_by}</span>
                    </span>
                    <Badge value={run.status} />
                  </summary>
                  <ul className="divide-y divide-slate-100 border-t border-slate-100 text-sm">
                    {run.checks.map((c) => (
                      <li
                        key={c.name}
                        className="flex items-start justify-between gap-4 px-4 py-2.5"
                      >
                        <div>
                          <div className="font-mono text-xs">{c.name}</div>
                          <div className="text-xs text-slate-500">{c.description}</div>
                          {!c.passed && (
                            <div className="mt-1 text-xs text-red-700">
                              {c.problems} problem(s): {c.examples.join(', ')}
                            </div>
                          )}
                        </div>
                        <Badge
                          value={c.passed ? 'passed' : 'failed'}
                          label={c.passed ? '✓ passed' : '✕ failed'}
                        />
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span className="inline-block text-slate-500 first-letter:uppercase">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
