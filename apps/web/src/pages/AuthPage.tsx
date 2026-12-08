import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorBox, Field, inputClass } from '../components/ui';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { TestModeBanner } from '../TestModeBanner';

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { login, register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await login(email, password);
      else await register(name, email, password);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen">
      <TestModeBanner />
      <div className="flex min-h-[calc(100vh-2rem)] items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <div className="mb-8 text-center">
            <div className="text-3xl font-bold tracking-tight">
              Pay<span className="text-indigo-600">Ledger</span>
            </div>
            <p className="mt-2 text-sm text-slate-500">
              Payments on a double-entry ledger. Test mode only.
            </p>
          </div>
          <form
            onSubmit={submit}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
          >
            <h1 className="text-lg font-semibold">
              {mode === 'login' ? 'Log in' : 'Create an account'}
            </h1>
            <ErrorBox error={error} />
            {mode === 'register' && (
              <Field label="Business name">
                <input
                  className={inputClass}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </Field>
            )}
            <Field label="Email">
              <input
                className={inputClass}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </Field>
            <Field
              label="Password"
              hint={mode === 'register' ? 'At least 10 characters.' : undefined}
            >
              <input
                className={inputClass}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={mode === 'register' ? 10 : 1}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
            </Field>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-slate-500">
            {mode === 'login' ? (
              <>
                No account?{' '}
                <Link className="text-indigo-600 hover:underline" to="/register">
                  Create one
                </Link>
              </>
            ) : (
              <>
                Have an account?{' '}
                <Link className="text-indigo-600 hover:underline" to="/login">
                  Log in
                </Link>
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
