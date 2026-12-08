import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { TestModeBanner } from '../TestModeBanner';

const NAV = [
  { to: '/', label: 'Overview', end: true },
  { to: '/payments', label: 'Payments' },
  { to: '/customers', label: 'Customers' },
  { to: '/balance', label: 'Balance' },
];
const DEVELOPERS = [
  { to: '/developers/api-keys', label: 'API keys' },
  { to: '/developers/webhooks', label: 'Webhooks' },
  { to: '/developers/events', label: 'Events' },
  { to: '/developers/logs', label: 'API logs' },
];

function Item({ to, label, end }: { to: string; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `block shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-indigo-50 font-medium text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`
      }
    >
      {label}
    </NavLink>
  );
}

export function Layout() {
  const { merchant, logout } = useAuth();
  return (
    <div className="min-h-screen">
      <div className="sticky top-0 z-10">
        <TestModeBanner />
      </div>
      <div className="mx-auto flex max-w-7xl flex-col md:flex-row">
        <aside className="border-b border-slate-200 p-4 md:min-h-[calc(100vh-2rem)] md:w-60 md:border-b-0 md:border-r">
          <div className="mb-3 flex items-start justify-between px-3 md:mb-6">
            <div className="min-w-0">
              <div className="text-lg font-bold tracking-tight">
                Pay<span className="text-indigo-600">Ledger</span>
              </div>
              <div className="truncate text-xs text-slate-500">{merchant?.name}</div>
            </div>
            <button
              onClick={logout}
              className="text-sm text-slate-600 hover:text-slate-900 md:hidden"
            >
              Log out
            </button>
          </div>
          {/* A scrollable row on phones, a sidebar from md up. */}
          <nav className="flex gap-1 overflow-x-auto md:block md:space-y-1 md:overflow-visible">
            {NAV.map((n) => (
              <Item key={n.to} {...n} />
            ))}
            <div className="hidden px-3 pt-4 pb-1 md:block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Developers
            </div>
            {DEVELOPERS.map((n) => (
              <Item key={n.to} {...n} />
            ))}
            {merchant?.role === 'admin' && (
              <>
                <div className="hidden px-3 pt-4 pb-1 md:block text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Platform
                </div>
                <Item to="/platform" label="Admin" />
              </>
            )}
          </nav>
          <div className="mt-8 hidden border-t border-slate-200 px-3 pt-4 md:block">
            <div className="truncate text-xs text-slate-500">{merchant?.email}</div>
            <button onClick={logout} className="mt-1 text-sm text-slate-600 hover:text-slate-900">
              Log out
            </button>
          </div>
        </aside>
        <main className="min-w-0 flex-1 p-4 md:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
