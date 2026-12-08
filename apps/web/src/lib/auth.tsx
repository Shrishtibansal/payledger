import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api, session, setUnauthorizedHandler } from './api';
import type { Merchant } from './types';

interface AuthState {
  merchant: Merchant | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

interface SessionResponse {
  token: string;
  merchant: Merchant;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [merchant, setMerchant] = useState<Merchant | null>(null);
  const [loading, setLoading] = useState(() => session.get() !== null);

  const logout = useCallback(() => {
    session.clear();
    setMerchant(null);
  }, []);

  // An expired token (15 minutes) anywhere in the app sends the user back to the login page.
  useEffect(() => setUnauthorizedHandler(logout), [logout]);

  useEffect(() => {
    if (!session.get()) return;
    api<Merchant>('/me')
      .then(setMerchant)
      .catch(logout)
      .finally(() => setLoading(false));
  }, [logout]);

  const value = useMemo<AuthState>(
    () => ({
      merchant,
      loading,
      logout,
      login: async (email, password) => {
        const res = await api<SessionResponse>('/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        session.set(res.token);
        setMerchant(res.merchant);
      },
      register: async (name, email, password) => {
        const res = await api<SessionResponse>('/auth/register', {
          method: 'POST',
          body: { name, email, password },
        });
        session.set(res.token);
        setMerchant(res.merchant);
      },
    }),
    [merchant, loading, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
