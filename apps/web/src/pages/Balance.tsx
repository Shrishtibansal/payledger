import { FormEvent, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorBox,
  Field,
  inputClass,
  Loading,
  Modal,
  Mono,
  PageHeader,
  Pager,
  Stat,
  Table,
} from '../components/ui';
import { api, ApiError, List, newIdempotencyKey, qs } from '../lib/api';
import { dateTime, shortTime, money, parseAmount, shortId } from '../lib/format';
import type { BalanceTransaction, Payout } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

export function Balance() {
  const balance = useApi<{ available: { amount: number; currency: string }[] }>('/v1/balance');
  const pager = useCursor();
  const txns = useApi<List<BalanceTransaction>>(
    `/v1/balance_transactions${qs({ limit: 20, starting_after: pager.cursor })}`,
  );
  const payouts = useApi<List<Payout>>('/v1/payouts?limit=10');
  const [paying, setPaying] = useState(false);
  const reloadAll = () => (balance.reload(), txns.reload(), payouts.reload());

  return (
    <>
      <PageHeader
        title="Balance"
        subtitle="Everything here is read from the ledger."
        actions={<Button onClick={() => setPaying(true)}>Create payout</Button>}
      />
      <ErrorBox error={balance.error ?? txns.error} />
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {balance.data?.available.length ? (
          balance.data.available.map((b) => (
            <Stat
              key={b.currency}
              label={`Available ${b.currency.toUpperCase()}`}
              value={money(b.amount, b.currency)}
              hint={b.amount < 0 ? 'Negative after refunds: covered by future charges' : undefined}
            />
          ))
        ) : (
          <Stat label="Available" value={money(0, 'usd')} />
        )}
      </div>
      <div className="grid gap-6 2xl:grid-cols-3">
        <div className="min-w-0 2xl:col-span-2">
          <Card title="Balance transactions">
            {txns.loading && !txns.data ? (
              <Loading />
            ) : !txns.data?.data.length ? (
              <Empty>No balance changes yet.</Empty>
            ) : (
              <Table
                rows={txns.data.data}
                columns={[
                  { header: 'Type', cell: (t) => <Badge value={t.type} /> },
                  { header: 'Amount', align: 'right', cell: (t) => money(t.amount, t.currency) },
                  {
                    header: 'Fee',
                    align: 'right',
                    cell: (t) => (t.fee ? money(-t.fee, t.currency) : '—'),
                  },
                  {
                    header: 'Net',
                    align: 'right',
                    cell: (t) => (
                      <span className={t.net < 0 ? 'text-red-700' : 'text-emerald-700'}>
                        {money(t.net, t.currency)}
                      </span>
                    ),
                  },
                  {
                    header: 'Balance',
                    align: 'right',
                    cell: (t) => (
                      <span className="font-medium">{money(t.balance, t.currency)}</span>
                    ),
                  },
                  {
                    header: 'Source',
                    cell: (t) => <Mono>{t.source ? shortId(t.source) : '—'}</Mono>,
                  },
                  {
                    header: 'Date',
                    cell: (t) => (
                      <span className="text-slate-500" title={dateTime(t.created)}>
                        {shortTime(t.created)}
                      </span>
                    ),
                  },
                ]}
              />
            )}
          </Card>
          {txns.data && (
            <Pager
              page={pager.page}
              hasMore={txns.data.has_more}
              onPrev={pager.prev}
              onNext={() => pager.next(txns.data!.data[txns.data!.data.length - 1].id)}
            />
          )}
        </div>
        <Card title="Recent payouts">
          {!payouts.data?.data.length ? (
            <Empty>No payouts yet.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {payouts.data.data.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <div className="font-medium tabular-nums">{money(p.amount, p.currency)}</div>
                    <div className="text-xs text-slate-500">
                      {p.status === 'paid'
                        ? `Paid ${dateTime(p.paid_at)}`
                        : `Arrives ${dateTime(p.arrival_date)}`}
                    </div>
                  </div>
                  <Badge value={p.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {paying && (
        <PayoutDialog
          onClose={() => setPaying(false)}
          onDone={() => (setPaying(false), reloadAll())}
        />
      )}
    </>
  );
}

function PayoutDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('usd');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(newIdempotencyKey);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minor = parseAmount(amount, currency);
    if (minor === null || minor <= 0) {
      setError(
        new ApiError(400, {
          type: 'invalid_request',
          code: 'amount_invalid',
          message: 'Enter a valid amount',
          request_id: '',
        }),
      );
      return;
    }
    setBusy(true);
    try {
      await api('/v1/payouts', {
        method: 'POST',
        idempotencyKey: key,
        body: { amount: minor, currency },
      });
      onDone();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Create payout" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <Field label="Amount">
              <input
                className={inputClass}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                placeholder="50.00"
              />
            </Field>
          </div>
          <Field label="Currency">
            <select
              className={inputClass}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              <option value="usd">USD</option>
              <option value="inr">INR</option>
              <option value="jpy">JPY</option>
            </select>
          </Field>
        </div>
        <p className="text-xs text-slate-500">
          Simulated bank transfer: marked paid after a short delay. No real money moves.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Pay out'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
