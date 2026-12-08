import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SecretOnce } from '../components/SecretOnce';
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
  Table,
} from '../components/ui';
import { api, ApiError, List } from '../lib/api';
import { dateTime } from '../lib/format';
import { EVENT_TYPES, type WebhookEndpoint } from '../lib/types';
import { useApi } from '../lib/useApi';

export function Webhooks() {
  const { data, error, loading, reload } = useApi<List<WebhookEndpoint>>(
    '/v1/webhook_endpoints?limit=100',
  );
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();

  return (
    <>
      <PageHeader
        title="Webhooks"
        subtitle="We POST signed events to your endpoints and retry with backoff until they answer 2xx."
        actions={<Button onClick={() => setCreating(true)}>Add endpoint</Button>}
      />
      <ErrorBox error={error} />
      <Card>
        {loading && !data ? (
          <Loading />
        ) : !data?.data.length ? (
          <Empty>No endpoints yet.</Empty>
        ) : (
          <Table
            rows={data.data}
            onRowClick={(e) => navigate(`/developers/webhooks/${e.id}`)}
            columns={[
              { header: 'URL', cell: (e) => <Mono>{e.url}</Mono> },
              {
                header: 'Events',
                cell: (e) => (
                  <span className="text-slate-600">
                    {e.enabled_events.includes('*')
                      ? 'All events'
                      : `${e.enabled_events.length} event${e.enabled_events.length > 1 ? 's' : ''}`}
                  </span>
                ),
              },
              { header: 'Status', cell: (e) => <Badge value={e.status} /> },
              {
                header: 'Created',
                cell: (e) => <span className="text-slate-500">{dateTime(e.created)}</span>,
              },
            ]}
          />
        )}
      </Card>
      {creating && <CreateEndpoint onClose={() => (setCreating(false), reload())} />}
    </>
  );
}

function CreateEndpoint({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [all, setAll] = useState(true);
  const [events, setEvents] = useState<string[]>([]);
  const [created, setCreated] = useState<WebhookEndpoint | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      setCreated(
        await api<WebhookEndpoint>('/v1/webhook_endpoints', {
          method: 'POST',
          body: { url, enabled_events: all ? ['*'] : events },
        }),
      );
    } catch (err) {
      setError(err as ApiError);
    }
  }

  return (
    <Modal title={created ? 'Signing secret' : 'Add webhook endpoint'} onClose={onClose}>
      {created?.secret ? (
        <SecretOnce label="signing secret" secret={created.secret} onDone={onClose} />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <ErrorBox error={error} />
          <Field
            label="Endpoint URL"
            hint="Must be public http(s). Private and local addresses are refused (SSRF protection), except in development."
          >
            <input
              className={inputClass}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.test/webhooks"
              required
            />
          </Field>
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium text-slate-700">Events</legend>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All
              events
            </label>
            {!all &&
              EVENT_TYPES.map((t) => (
                <label key={t} className="flex items-center gap-2 pl-4 font-mono text-xs">
                  <input
                    type="checkbox"
                    checked={events.includes(t)}
                    onChange={(e) =>
                      setEvents((cur) =>
                        e.target.checked ? [...cur, t] : cur.filter((x) => x !== t),
                      )
                    }
                  />
                  {t}
                </label>
              ))}
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!all && events.length === 0}>
              Add endpoint
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
