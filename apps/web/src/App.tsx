import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { AuthProvider, useAuth } from './lib/auth';
import { Admin } from './pages/Admin';
import { ApiKeys } from './pages/ApiKeys';
import { ApiLogs } from './pages/ApiLogs';
import { AuthPage } from './pages/AuthPage';
import { Balance } from './pages/Balance';
import { CustomerDetail } from './pages/CustomerDetail';
import { Customers } from './pages/Customers';
import { Events } from './pages/Events';
import { Overview } from './pages/Overview';
import { PaymentDetail } from './pages/PaymentDetail';
import { Payments } from './pages/Payments';
import { WebhookDetail } from './pages/WebhookDetail';
import { Webhooks } from './pages/Webhooks';

function Routed() {
  const { merchant, loading } = useAuth();
  if (loading) return <Loading />;
  if (!merchant) {
    return (
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        <Route path="payments" element={<Payments />} />
        <Route path="payments/:id" element={<PaymentDetail />} />
        <Route path="customers" element={<Customers />} />
        <Route path="customers/:id" element={<CustomerDetail />} />
        <Route path="balance" element={<Balance />} />
        <Route path="developers/api-keys" element={<ApiKeys />} />
        <Route path="developers/webhooks" element={<Webhooks />} />
        <Route path="developers/webhooks/:id" element={<WebhookDetail />} />
        <Route path="developers/events" element={<Events />} />
        <Route path="developers/logs" element={<ApiLogs />} />
        <Route
          path="platform"
          element={merchant.role === 'admin' ? <Admin /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routed />
      </AuthProvider>
    </BrowserRouter>
  );
}
