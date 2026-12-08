import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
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
  Table,
} from '../components/ui';
import { api, ApiError, List, newIdempotencyKey, qs } from '../lib/api';
import { dateTime, shortId } from '../lib/format';
import type { Customer } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

export function Customers() {
  const pager = useCursor();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const { data, error, loading, reload } = useApi<List<Customer>>(
    `/v1/customers${qs({ limit: 20, starting_after: pager.cursor })}`,
  );

  return (
    <>
      <PageHeader
        title="Customers"
        actions={<Button onClick={() => setCreating(true)}>Add customer</Button>}
      />
      <ErrorBox error={error} />
      <Card>
        {loading && !data ? (
          <Loading />
        ) : !data?.data.length ? (
          <Empty>No customers yet.</Empty>
        ) : (
          <Table
            rows={data.data}
            onRowClick={(c) => navigate(`/customers/${c.id}`)}
            columns={[
              { header: 'Name', cell: (c) => <span className="font-medium">{c.name ?? '—'}</span> },
              { header: 'Email', cell: (c) => c.email ?? '—' },
              { header: 'ID', cell: (c) => <Mono>{shortId(c.id)}</Mono> },
              {
                header: 'Created',
                cell: (c) => <span className="text-slate-500">{dateTime(c.created)}</span>,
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
      {creating && (
        <CreateCustomer
          onClose={() => setCreating(false)}
          onDone={() => (setCreating(false), pager.reset(), reload())}
        />
      )}
    </>
  );
}

function CreateCustomer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/v1/customers', {
        method: 'POST',
        idempotencyKey: key,
        body: { name: name || undefined, email: email || undefined },
      });
      onDone();
    } catch (err) {
      setError(err as ApiError);
    }
  }

  return (
    <Modal title="Add customer" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={error} />
        <Field label="Name">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email">
          <input
            className={inputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Add</Button>
        </div>
      </form>
    </Modal>
  );
}
