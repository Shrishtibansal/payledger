import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TestPaymentButton } from '../components/TestPaymentButton';
import {
  Badge,
  Card,
  Empty,
  ErrorBox,
  Loading,
  Mono,
  PageHeader,
  Pager,
  Table,
} from '../components/ui';
import { List, qs } from '../lib/api';
import { dateTime, money, shortId } from '../lib/format';
import type { PaymentIntent } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

const FILTERS = [
  '',
  'succeeded',
  'requires_payment_method',
  'requires_confirmation',
  'processing',
  'canceled',
];

export function Payments() {
  const [status, setStatus] = useState('');
  const pager = useCursor();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<List<PaymentIntent>>(
    `/v1/payment_intents${qs({ limit: 20, status, starting_after: pager.cursor })}`,
  );

  return (
    <>
      <PageHeader
        title="Payments"
        actions={<TestPaymentButton onDone={(pi) => (reload(), navigate(`/payments/${pi.id}`))} />}
      />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <button
            key={f || 'all'}
            onClick={() => (setStatus(f), pager.reset())}
            className={`rounded-full px-3 py-1 text-xs font-medium ${status === f ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}
          >
            {f ? f.replace(/_/g, ' ') : 'All'}
          </button>
        ))}
      </div>
      <ErrorBox error={error} />
      <Card>
        {loading && !data ? (
          <Loading />
        ) : !data?.data.length ? (
          <Empty>No payments yet. Use “Create test payment” or the API.</Empty>
        ) : (
          <Table
            rows={data.data}
            onRowClick={(p) => navigate(`/payments/${p.id}`)}
            columns={[
              {
                header: 'Amount',
                cell: (p) => (
                  <span className="font-medium tabular-nums">{money(p.amount, p.currency)}</span>
                ),
              },
              { header: 'Status', cell: (p) => <Badge value={p.status} /> },
              {
                header: 'Description',
                cell: (p) => <span className="text-slate-600">{p.description ?? '—'}</span>,
              },
              {
                header: 'Error',
                cell: (p) => (p.last_payment_error ? <Mono>{p.last_payment_error.code}</Mono> : ''),
              },
              { header: 'ID', cell: (p) => <Mono>{shortId(p.id)}</Mono> },
              {
                header: 'Created',
                cell: (p) => <span className="text-slate-500">{dateTime(p.created)}</span>,
              },
            ]}
          />
        )}
      </Card>
      {data && (
        <Pager
          page={pager.page}
          hasMore={data.has_more}
          onPrev={pager.prev}
          onNext={() => pager.next(data.data[data.data.length - 1].id)}
        />
      )}
    </>
  );
}
