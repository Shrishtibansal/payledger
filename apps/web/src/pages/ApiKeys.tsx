import { FormEvent, useState } from 'react';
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
import type { ApiKey } from '../lib/types';
import { useApi } from '../lib/useApi';

export function ApiKeys() {
  const { data, error, loading, reload } = useApi<List<ApiKey>>('/dashboard/api-keys');
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);

  async function revoke(key: ApiKey) {
    if (!window.confirm(`Revoke "${key.name}"? Requests using it will fail immediately.`)) return;
    try {
      await api(`/dashboard/api-keys/${key.id}`, { method: 'DELETE' });
      reload();
    } catch (err) {
      setActionError(err as ApiError);
    }
  }

  return (
    <>
      <PageHeader
        title="API keys"
        subtitle="Secret keys authenticate your server's requests to /v1."
        actions={<Button onClick={() => setCreating(true)}>Create secret key</Button>}
      />
      <ErrorBox error={error ?? actionError} />
      <Card>
        {loading && !data ? (
          <Loading />
        ) : !data?.data.length ? (
          <Empty>No keys yet. Create one to call the API.</Empty>
        ) : (
          <Table
            rows={data.data}
            columns={[
              { header: 'Name', cell: (k) => <span className="font-medium">{k.name}</span> },
              { header: 'Key', cell: (k) => <Mono>{k.redacted}</Mono> },
              { header: 'Status', cell: (k) => <Badge value={k.revoked ? 'revoked' : 'active'} /> },
              {
                header: 'Last used',
                cell: (k) => <span className="text-slate-500">{dateTime(k.last_used)}</span>,
              },
              {
                header: 'Created',
                cell: (k) => <span className="text-slate-500">{dateTime(k.created)}</span>,
              },
              {
                header: '',
                cell: (k) =>
                  k.revoked ? null : (
                    <Button variant="danger" onClick={() => revoke(k)}>
                      Revoke
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
      {creating && <CreateKey onClose={() => (setCreating(false), reload())} />}
    </>
  );
}

function CreateKey({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [created, setCreated] = useState<ApiKey | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      setCreated(await api<ApiKey>('/dashboard/api-keys', { method: 'POST', body: { name } }));
    } catch (err) {
      setError(err as ApiError);
    }
  }

  return (
    <Modal title={created ? 'Your new secret key' : 'Create secret key'} onClose={onClose}>
      {created?.secret ? (
        <SecretOnce label="secret key" secret={created.secret} onDone={onClose} />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <ErrorBox error={error} />
          <Field label="Name" hint="Where will this key be used? e.g. “Production server”.">
            <input
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Create</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
