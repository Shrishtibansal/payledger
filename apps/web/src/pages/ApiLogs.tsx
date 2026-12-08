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
import { dateTime, shortTime } from '../lib/format';
import type { ApiLog } from '../lib/types';
import { useApi, useCursor } from '../lib/useApi';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function ApiLogs() {
  const pager = useCursor();
  const { data, error, loading, reload } = useApi<List<ApiLog>>(
    `/dashboard/api-logs${qs({ limit: 25, starting_after: pager.cursor })}`,
  );

  return (
    <>
      <PageHeader
        title="API logs"
        subtitle="Requests made with your API keys in the last 7 days. Bodies are never stored."
        actions={
          <button className="text-sm text-indigo-600 hover:underline" onClick={reload}>
            Refresh
          </button>
        }
      />
      <ErrorBox error={error} />
      <Card>
        {loading && !data ? (
          <Loading />
        ) : !data?.data.length ? (
          <Empty>No API requests yet. Call the API with one of your keys.</Empty>
        ) : (
          <Table
            rows={data.data}
            columns={[
              {
                header: 'Status',
                cell: (l) => (
                  <Badge
                    value={
                      l.status < 400
                        ? 'succeeded'
                        : l.status < 500
                          ? 'requires_payment_method'
                          : 'failed'
                    }
                    label={String(l.status)}
                  />
                ),
              },
              { header: 'Method', cell: (l) => <Mono>{l.method}</Mono> },
              {
                header: 'Path',
                cell: (l) => (
                  <span title={l.path}>
                    <Mono>{l.path.replace(UUID, (id) => `${id.slice(0, 8)}…`)}</Mono>
                  </span>
                ),
              },
              { header: 'Duration', align: 'right', cell: (l) => `${l.duration_ms} ms` },
              {
                header: 'Request id',
                cell: (l) => (
                  <span title={l.request_id}>
                    <Mono>{l.request_id.slice(0, 14)}…</Mono>
                  </span>
                ),
              },
              {
                header: 'Time',
                cell: (l) => (
                  <span className="text-slate-500" title={dateTime(l.created)}>
                    {shortTime(l.created)}
                  </span>
                ),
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
