import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TestPaymentButton } from '../components/TestPaymentButton';
import { Card, ErrorBox, Loading, PageHeader, Stat } from '../components/ui';
import { VolumeChart } from '../components/VolumeChart';
import { money } from '../lib/format';
import { useApi } from '../lib/useApi';

interface Overview {
  volume: { day: string; currency: string; amount: number; count: number }[];
  success_rate: number | null;
  attempts: number;
  totals: { currency: string; gross: number; refunded: number; payments: number }[];
  customers: number;
  available: { currency: string; amount: number }[];
}

export function Overview() {
  const { data, error, loading, reload } = useApi<Overview>('/dashboard/overview');
  const navigate = useNavigate();
  // Busiest currency first, so the chart opens on the one with the most payments.
  const currencies = data
    ? [
        ...new Set([
          ...[...data.totals].sort((a, b) => b.payments - a.payments).map((t) => t.currency),
          ...data.volume.map((v) => v.currency),
        ]),
      ]
    : [];
  const [picked, setPicked] = useState<string | null>(null);
  const currency = picked ?? currencies[0] ?? 'usd';

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Last 30 days"
        actions={<TestPaymentButton onDone={(pi) => (reload(), navigate(`/payments/${pi.id}`))} />}
      />
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : data ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              label="Available balance"
              value={
                data.available.length
                  ? data.available.map((a) => money(a.amount, a.currency)).join(' · ')
                  : money(0, 'usd')
              }
            />
            <Stat
              label="Gross volume"
              value={
                data.totals.length
                  ? data.totals.map((t) => money(t.gross, t.currency)).join(' · ')
                  : money(0, 'usd')
              }
              hint={`${data.totals.reduce((s, t) => s + t.payments, 0)} succeeded payments`}
            />
            <Stat
              label="Success rate"
              value={data.success_rate === null ? '—' : `${(data.success_rate * 100).toFixed(1)}%`}
              hint={`${data.attempts} confirmation attempts`}
            />
            <Stat label="Customers" value={data.customers} />
          </div>
          <Card
            title={`Succeeded volume per day (${currency.toUpperCase()})`}
            actions={
              currencies.length > 1 ? (
                <select
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs"
                  value={currency}
                  onChange={(e) => setPicked(e.target.value)}
                >
                  {currencies.map((c) => (
                    <option key={c} value={c}>
                      {c.toUpperCase()}
                    </option>
                  ))}
                </select>
              ) : undefined
            }
          >
            <VolumeChart
              data={data.volume.filter((v) => v.currency === currency)}
              currency={currency}
            />
          </Card>
          {data.totals.length > 0 && (
            <Card title="Totals by currency">
              <div className="grid gap-4 sm:grid-cols-3">
                {data.totals.map((t) => (
                  <div key={t.currency} className="rounded-lg bg-slate-50 p-4 text-sm">
                    <div className="font-semibold">{t.currency.toUpperCase()}</div>
                    <div className="mt-2 flex justify-between">
                      <span className="text-slate-500">Gross</span>
                      <span className="tabular-nums">{money(t.gross, t.currency)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Refunded</span>
                      <span className="tabular-nums">{money(t.refunded, t.currency)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Payments</span>
                      <span className="tabular-nums">{t.payments}</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      ) : null}
    </>
  );
}
