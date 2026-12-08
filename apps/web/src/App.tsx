import { TestModeBanner } from './TestModeBanner';

export function App() {
  return (
    <div className="min-h-screen">
      <TestModeBanner />
      <main className="mx-auto max-w-3xl p-8">
        <h1 className="text-2xl font-bold">PayLedger</h1>
        <p className="mt-2 text-slate-600">
          A Stripe-style payments API built on a double-entry ledger. The dashboard is built in
          Phase 8.
        </p>
      </main>
    </div>
  );
}
