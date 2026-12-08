import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Card, Empty, ErrorBox, Loading, Mono, PageHeader, Table } from '../components/ui';
import type { List } from '../lib/api';
import { dateTime, money } from '../lib/format';
import type { Customer, PaymentIntent } from '../lib/types';
import { useApi } from '../lib/useApi';

export function CustomerDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const customer = useApi<Customer>(`/v1/customers/${id}`);
  const payments = useApi<List<PaymentIntent>>(`/v1/payment_intents?customer=${id}&limit=50`);

  if (customer.loading && !customer.data) return <Loading />;
  if (!customer.data) return <ErrorBox error={customer.error} />;
  const c = customer.data;

  return (
    <>
      <div className="mb-2 text-sm">
        <Link to="/customers" className="text-indigo-600 hover:underline">
          ← Customers
        </Link>
      </div>
      <PageHeader title={c.name ?? c.email ?? 'Customer'} subtitle={c.email ?? undefined} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details">
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">ID</dt>
              <dd>
                <Mono>{c.id}</Mono>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Created</dt>
              <dd>{dateTime(c.created)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Metadata</dt>
              <dd>
                {Object.keys(c.metadata).length ? (
                  <pre className="mt-1 rounded bg-slate-50 p-2 text-xs">
                    {JSON.stringify(c.metadata, null, 2)}
                  </pre>
                ) : (
                  '—'
                )}
              </dd>
            </div>
          </dl>
        </Card>
        <div className="lg:col-span-2">
          <Card title="Payments">
            {!payments.data?.data.length ? (
              <Empty>No payments for this customer.</Empty>
            ) : (
              <Table
                rows={payments.data.data}
                onRowClick={(p) => navigate(`/payments/${p.id}`)}
                columns={[
                  { header: 'Amount', cell: (p) => money(p.amount, p.currency) },
                  { header: 'Status', cell: (p) => <Badge value={p.status} /> },
                  { header: 'Created', cell: (p) => dateTime(p.created) },
                ]}
              />
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
