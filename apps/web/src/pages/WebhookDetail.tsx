import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorBox,
  Loading,
  Mono,
  PageHeader,
  Pager,
  Table,
} from '../components/ui';
import { api, ApiError, List, qs } from '../lib/api';
import { dateTime } from '../lib/format';
import type { WebhookDelivery, WebhookEndpoint } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

export function WebhookDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const endpoint = useApi<WebhookEndpoint>(`/v1/webhook_endpoints/${id}`);
  const pager = useCursor();
  const deliveries = useApi<List<WebhookDelivery>>(
    `/v1/webhook_endpoints/${id}/deliveries${qs({ limit: 20, starting_after: pager.cursor })}`,
  );
  const [open, setOpen] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>, message: string) {
    setActionError(null);
    try {
      await fn();
      setNotice(message);
      endpoint.reload();
      deliveries.reload();
    } catch (err) {
      setActionError(err as ApiError);
    }
  }

  if (endpoint.loading && !endpoint.data) return <Loading />;
  if (!endpoint.data) return <ErrorBox error={endpoint.error} />;
  const e = endpoint.data;

  return (
    <>
      <div className="mb-2 text-sm">
        <Link to="/developers/webhooks" className="text-indigo-600 hover:underline">
          ← Webhooks
        </Link>
      </div>
      <PageHeader
        title="Webhook endpoint"
        subtitle={e.url}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                act(
                  () => api(`/v1/webhook_endpoints/${e.id}/test`, { method: 'POST' }),
                  'Test event queued. The worker sends it within a second.',
                )
              }
            >
              Send test event
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                act(
                  () =>
                    api(`/v1/webhook_endpoints/${e.id}`, {
                      method: 'PATCH',
                      body: { disabled: e.status === 'enabled' },
                    }),
                  e.status === 'enabled' ? 'Endpoint disabled.' : 'Endpoint enabled.',
                )
              }
            >
              {e.status === 'enabled' ? 'Disable' : 'Enable'}
            </Button>
            <Button
              variant="danger"
              onClick={() =>
                window.confirm('Delete this endpoint? Pending deliveries stop.') &&
                api(`/v1/webhook_endpoints/${e.id}`, { method: 'DELETE' }).then(() =>
                  navigate('/developers/webhooks'),
                )
              }
            >
              Delete
            </Button>
          </>
        }
      />
      <ErrorBox error={actionError} />
      {notice && (
        <div className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      <div className="mb-6 grid gap-4 text-sm sm:grid-cols-3">
        <Card title="Status">
          <Badge value={e.status} />
        </Card>
        <Card title="Events">
          {e.enabled_events.includes('*') ? (
            <span className="text-sm">All events</span>
          ) : (
            <span className="font-mono text-xs">{e.enabled_events.join(', ')}</span>
          )}
        </Card>
        <Card title="Signature">
          <span className="text-xs text-slate-600">
            Header <Mono>PayLedger-Signature: t=…,v1=…</Mono> — HMAC-SHA256 of “t.body”.
          </span>
        </Card>
      </div>
      <Card
        title="Deliveries"
        actions={
          <Button variant="secondary" onClick={deliveries.reload}>
            Refresh
          </Button>
        }
      >
        {!deliveries.data?.data.length ? (
          <Empty>No deliveries yet. Send a test event, or create a payment.</Empty>
        ) : (
          <Table
            rows={deliveries.data.data}
            onRowClick={(d) => setOpen(open === d.id ? null : d.id)}
            columns={[
              { header: 'Event', cell: (d) => <Mono>{d.event_type}</Mono> },
              { header: 'Status', cell: (d) => <Badge value={d.status} /> },
              { header: 'Attempts', align: 'right', cell: (d) => d.attempt_count },
              {
                header: 'Response',
                cell: (d) =>
                  d.last_response_status ? (
                    <Mono>HTTP {d.last_response_status}</Mono>
                  ) : d.last_error ? (
                    <span className="text-xs text-red-700">{d.last_error.slice(0, 40)}</span>
                  ) : (
                    '—'
                  ),
              },
              {
                header: 'Next retry',
                cell: (d) => (
                  <span className="text-slate-500">
                    {d.next_attempt ? dateTime(d.next_attempt) : '—'}
                  </span>
                ),
              },
              {
                header: '',
                cell: (d) => (
                  <Button
                    variant="secondary"
                    onClick={(ev) => (
                      ev.stopPropagation(),
                      act(
                        () => api(`/v1/webhook_deliveries/${d.id}/retry`, { method: 'POST' }),
                        'Delivery queued again.',
                      )
                    )}
                  >
                    Resend
                  </Button>
                ),
              },
            ]}
          />
        )}
        {open && deliveries.data && (
          <DeliveryBody d={deliveries.data.data.find((d) => d.id === open)!} />
        )}
      </Card>
      {deliveries.data && (
        <Pager
          page={pager.page}
          hasMore={deliveries.data.has_more}
          onPrev={pager.prev}
          onNext={() => pager.next(deliveries.data!.data[deliveries.data!.data.length - 1].id)}
        />
      )}
    </>
  );
}

function DeliveryBody({ d }: { d: WebhookDelivery }) {
  return (
    <div className="mt-6 space-y-2 rounded-lg bg-slate-50 p-4 text-xs">
      <div>
        <span className="text-slate-500">Delivery</span> <Mono>{d.id}</Mono> ·{' '}
        <span className="text-slate-500">event</span> <Mono>{d.event}</Mono>
      </div>
      <div>
        <span className="text-slate-500">Last attempt</span> {dateTime(d.last_attempt)}
      </div>
      {d.last_error && <div className="text-red-700">Error: {d.last_error}</div>}
      <div className="text-slate-500">Response body (first 2 KB)</div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-2">
        {d.last_response_body || '(empty)'}
      </pre>
    </div>
  );
}
