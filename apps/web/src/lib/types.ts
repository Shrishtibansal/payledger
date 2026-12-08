export interface Merchant {
  id: string;
  name: string;
  email: string;
  role: 'merchant' | 'admin';
  created: number;
}

export interface PaymentIntent {
  id: string;
  amount: number;
  currency: string;
  status:
    'requires_payment_method' | 'requires_confirmation' | 'processing' | 'succeeded' | 'canceled';
  customer: string | null;
  payment_method: string | null;
  description: string | null;
  metadata: Record<string, string>;
  fee_amount: number | null;
  net_amount: number | null;
  last_payment_error: { code: string; message: string } | null;
  processor_reference: string | null;
  created: number;
}

export interface Refund {
  id: string;
  payment_intent: string;
  amount: number;
  currency: string;
  reason: string | null;
  status: string;
  created: number;
}

export interface Customer {
  id: string;
  email: string | null;
  name: string | null;
  metadata: Record<string, string>;
  created: number;
}

export interface Payout {
  id: string;
  amount: number;
  currency: string;
  status: 'pending' | 'paid';
  arrival_date: number;
  paid_at: number | null;
  created: number;
}

export interface BalanceTransaction {
  id: string;
  type: 'charge' | 'refund' | 'payout' | 'adjustment';
  amount: number;
  fee: number;
  net: number;
  balance: number;
  currency: string;
  source: string | null;
  created: number;
}

export interface EventPayload {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

export interface ApiKey {
  id: string;
  name: string;
  redacted: string;
  created: number;
  last_used: number | null;
  revoked: number | null;
  secret?: string;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  enabled_events: string[];
  description: string | null;
  status: 'enabled' | 'disabled';
  created: number;
  secret?: string;
}

export interface WebhookDelivery {
  id: string;
  event: string;
  event_type: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'dead';
  attempt_count: number;
  next_attempt: number | null;
  last_attempt: number | null;
  last_response_status: number | null;
  last_response_body: string | null;
  last_error: string | null;
  created: number;
}

export interface ApiLog {
  id: string;
  request_id: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  created: number;
}

export interface ReconciliationRun {
  id: string;
  status: 'passed' | 'failed';
  checks: {
    name: string;
    description: string;
    passed: boolean;
    problems: number;
    examples: string[];
  }[];
  triggered_by: string;
  started_at: string;
  finished_at: string;
}

export const EVENT_TYPES = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'refund.created',
  'payout.created',
  'payout.paid',
  'customer.created',
] as const;

export const TEST_CARDS = [
  { number: '4242424242424242', label: 'Visa 4242 — approved' },
  { number: '5555555555554444', label: 'Mastercard 4444 — approved' },
  { number: '4000000000000002', label: '0002 — declined (card_declined)' },
  { number: '4000000000009995', label: '9995 — declined (insufficient_funds)' },
  { number: '4000000000000069', label: '0069 — declined (expired_card)' },
  { number: '4000000000000119', label: '0119 — processor error (stays processing)' },
] as const;
