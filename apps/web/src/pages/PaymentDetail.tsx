import { FormEvent, ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  inputClass,
  Loading,
  Modal,
  Mono,
  PageHeader,
  Table,
} from '../components/ui';
import { api, ApiError, newIdempotencyKey } from '../lib/api';
import { dateTime, money, parseAmount } from '../lib/format';
import type { EventPayload, PaymentIntent, Refund } from '../lib/types';
import { useApi } from '../lib/useApi';

interface Detail {
  payment: PaymentIntent;
  card: { brand: string; last4: string } | null;
  refunds: Refund[];
  amount_refunded: number;
  events: EventPayload[];
  ledger: {
    entry_id: string;
    transaction_id: string;
    type: string;
    account: string;
    direction: 'debit' | 'credit';
    amount: number;
    currency: string;
  }[];
}

export function PaymentDetail() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi<Detail>(`/dashboard/payments/${id}`);
  const [refunding, setRefunding] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const p = data.payment;
  const remaining = p.amount - data.amount_refunded;

  async function cancel() {
    setActionError(null);
    try {
      await api(`/v1/payment_intents/${p.id}/cancel`, {
        method: 'POST',
        idempotencyKey: newIdempotencyKey(),
      });
      reload();
    } catch (err) {
      setActionError(err as ApiError);
    }
  }

  return (
    <>
      <div className="mb-2 text-sm">
        <Link to="/payments" className="text-indigo-600 hover:underline">
          ← Payments
        </Link>
      </div>
      <PageHeader
        title={money(p.amount, p.currency)}
        subtitle={p.description ?? undefined}
        actions={
          <>
            {p.status === 'succeeded' && remaining > 0 && (
              <Button onClick={() => setRefunding(true)}>Refund</Button>
            )}
            {(p.status === 'requires_payment_method' || p.status === 'requires_confirmation') && (
              <Button variant="danger" onClick={cancel}>
                Cancel payment
              </Button>
            )}
          </>
        }
      />
      <ErrorBox error={actionError} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Summary">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <Item label="Status" value={<Badge value={p.status} />} />
              <Item
                label="Card"
                value={data.card ? `${data.card.brand} •••• ${data.card.last4}` : '—'}
              />
              <Item label="Created" value={dateTime(p.created)} />
              <Item
                label="Fee"
                value={p.fee_amount === null ? '—' : money(p.fee_amount, p.currency)}
              />
              <Item
                label="Net"
                value={p.net_amount === null ? '—' : money(p.net_amount, p.currency)}
              />
              <Item label="Refunded" value={money(data.amount_refunded, p.currency)} />
              <Item label="ID" value={<Mono>{p.id}</Mono>} />
              <Item
                label="Processor reference"
                value={<Mono>{p.processor_reference ?? '—'}</Mono>}
              />
              {p.customer && (
                <Item
                  label="Customer"
                  value={
                    <Link
                      className="text-indigo-600 hover:underline"
                      to={`/customers/${p.customer}`}
                    >
                      View customer
                    </Link>
                  }
                />
              )}
            </dl>
            {p.last_payment_error && (
              <div className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
                Last attempt failed: {p.last_payment_error.message}{' '}
                <Mono>{p.last_payment_error.code}</Mono>
              </div>
            )}
          </Card>

          <Card title="Ledger entries">
            {data.ledger.length === 0 ? (
              <p className="text-sm text-slate-500">
                Nothing posted — money only moves when a payment succeeds.
              </p>
            ) : (
              <>
                <p className="mb-4 text-xs text-slate-500">
                  Double entry: in every transaction the debits equal the credits. The database
                  refuses anything else.
                </p>
                <Table
                  rows={data.ledger.map((l) => ({ ...l, id: l.entry_id }))}
                  columns={[
                    { header: 'Transaction', cell: (l) => <Badge value={l.type} /> },
                    { header: 'Account', cell: (l) => <Mono>{l.account}</Mono> },
                    {
                      header: 'Debit',
                      align: 'right',
                      cell: (l) => (l.direction === 'debit' ? money(l.amount, l.currency) : ''),
                    },
                    {
                      header: 'Credit',
                      align: 'right',
                      cell: (l) => (l.direction === 'credit' ? money(l.amount, l.currency) : ''),
                    },
                  ]}
                />
              </>
            )}
          </Card>

          {data.refunds.length > 0 && (
            <Card title="Refunds">
              <Table
                rows={data.refunds}
                columns={[
                  { header: 'Amount', cell: (r) => money(r.amount, r.currency) },
                  { header: 'Reason', cell: (r) => r.reason?.replace(/_/g, ' ') ?? '—' },
                  { header: 'Status', cell: (r) => <Badge value={r.status} /> },
                  { header: 'Created', cell: (r) => dateTime(r.created) },
                ]}
              />
            </Card>
          )}
        </div>

        <Card title="Timeline">
          <ol className="space-y-4 text-sm">
            <TimelineItem title="Payment created" time={p.created} />
            {data.events.map((e) => (
              <TimelineItem key={e.id} title={e.type} time={e.created} mono />
            ))}
          </ol>
        </Card>
      </div>
      {refunding && (
        <RefundDialog
          payment={p}
          remaining={remaining}
          onClose={() => setRefunding(false)}
          onDone={() => (setRefunding(false), reload())}
        />
      )}
    </>
  );
}

function Item({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-all">{value}</dd>
    </div>
  );
}

function TimelineItem({ title, time, mono }: { title: string; time: number; mono?: boolean }) {
  return (
    <li className="relative border-l-2 border-indigo-100 pl-4">
      <span className="absolute -left-[5px] top-1.5 h-2 w-2 rounded-full bg-indigo-500" />
      <div className={mono ? 'font-mono text-xs text-slate-800' : 'font-medium'}>{title}</div>
      <div className="text-xs text-slate-500">{dateTime(time)}</div>
    </li>
  );
}

function RefundDialog({
  payment,
  remaining,
  onClose,
  onDone,
}: {
  payment: PaymentIntent;
  remaining: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const exponent = payment.currency === 'jpy' ? 0 : 2;
  const [amount, setAmount] = useState((remaining / 10 ** exponent).toFixed(exponent));
  const [reason, setReason] = useState('requested_by_customer');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per dialog: pressing the button twice (or retrying after a network error) can never refund twice.
  const [key] = useState(newIdempotencyKey);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const minor = parseAmount(amount, payment.currency);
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
    setError(null);
    try {
      await api('/v1/refunds', {
        method: 'POST',
        idempotencyKey: key,
        body: { payment_intent: payment.id, amount: minor, reason },
      });
      onDone();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Refund payment" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <Field
          label={`Amount (${payment.currency.toUpperCase()})`}
          hint={`Up to ${money(remaining, payment.currency)}. Fees are not returned.`}
        >
          <input
            className={inputClass}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
          />
        </Field>
        <Field label="Reason">
          <select className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="requested_by_customer">Requested by customer</option>
            <option value="duplicate">Duplicate</option>
            <option value="fraudulent">Fraudulent</option>
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Refunding…' : 'Refund'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
