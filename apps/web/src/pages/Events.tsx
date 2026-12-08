import { useState } from 'react';
import { Card, Empty, ErrorBox, Loading, Mono, PageHeader, Pager, Table } from '../components/ui';
import { List, qs } from '../lib/api';
import { dateTime, shortId, shortTime } from '../lib/format';
import { EVENT_TYPES, type EventPayload } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

export function Events() {
  const [type, setType] = useState('');
  const pager = useCursor();
  const [open, setOpen] = useState<string | null>(null);
  const { data, error, loading } = useApi<List<EventPayload>>(
    `/v1/events${qs({ limit: 20, type, starting_after: pager.cursor })}`,
  );
  const selected = data?.data.find((e) => e.id === open);

  return (
    <>
      <PageHeader
        title="Events"
        subtitle="Immutable records of what happened, written in the same transaction as the change."
        actions={
          <select
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            value={type}
            onChange={(e) => (setType(e.target.value), pager.reset())}
            aria-label="Event type"
          >
            <option value="">All types</option>
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        }
      />
      <ErrorBox error={error} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <Card>
          {loading && !data ? (
            <Loading />
          ) : !data?.data.length ? (
            <Empty>No events.</Empty>
          ) : (
            <Table
              rows={data.data}
              onRowClick={(e) => setOpen(e.id)}
              columns={[
                { header: 'Type', cell: (e) => <Mono>{e.type}</Mono> },
                {
                  header: 'Object',
                  cell: (e) => <Mono>{shortId(String(e.data.object.id ?? ''))}</Mono>,
                },
                {
                  header: 'Created',
                  cell: (e) => (
                    <span className="text-slate-500" title={dateTime(e.created)}>
                      {shortTime(e.created)}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Card>
        <Card title={selected ? selected.type : 'Event payload'}>
          {selected ? (
            <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-all rounded bg-slate-900 p-4 text-xs text-slate-100">
              {JSON.stringify(selected, null, 2)}
            </pre>
          ) : (
            <p className="text-sm text-slate-500">
              Select an event to see the exact JSON your webhook receives.
            </p>
          )}
        </Card>
      </div>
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
