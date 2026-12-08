import { randomUUID } from 'node:crypto';

/**
 * Demo data for the dashboard, created ONLY through the public HTTP API, so every row goes
 * through the same validation, ledger postings, events and webhooks as a real integration.
 * All data is fake: example.test emails, published test card numbers, test mode only.
 *
 *   npm run seed -w apps/api            # against a running local API
 *   node dist/database/seed.js          # inside the Docker image
 *
 * Env: SEED_API_URL (default http://localhost:3000), SEED_EMAIL, SEED_PASSWORD.
 * Safe to run twice: if the demo merchant already has payments, it does nothing.
 */
const API = (process.env.SEED_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const EMAIL = process.env.SEED_EMAIL ?? 'demo@payledger.test';
const PASSWORD = process.env.SEED_PASSWORD ?? 'demo-password-123';

const CARD = {
  visa: '4242424242424242',
  mastercard: '5555555555554444',
  declined: '4000000000000002',
  insufficientFunds: '4000000000009995',
  expired: '4000000000000069',
};

const CUSTOMERS = [
  'Maya Fernandes',
  'Liam Okafor',
  'Sofia Lindqvist',
  'Arjun Mehta',
  'Hana Sato',
  'Diego Alvarez',
  'Chloe Martin',
  'Noah Becker',
];

type Payment = {
  amount: number;
  currency: 'usd' | 'inr' | 'jpy';
  card: string;
  customer: number;
  description: string;
};

/** Minor units: 12900 usd = $129.00; 249900 inr = ₹2,499.00; 4800 jpy = ¥4,800. */
const PAYMENTS: Payment[] = [
  { amount: 12900, currency: 'usd', card: CARD.visa, customer: 0, description: 'Standing desk' },
  { amount: 2499, currency: 'usd', card: CARD.mastercard, customer: 1, description: 'Cable kit' },
  { amount: 45000, currency: 'usd', card: CARD.visa, customer: 2, description: 'Annual plan' },
  { amount: 1999, currency: 'usd', card: CARD.declined, customer: 3, description: 'Mouse pad' },
  { amount: 8900, currency: 'usd', card: CARD.visa, customer: 4, description: 'Headphones' },
  { amount: 349900, currency: 'inr', card: CARD.visa, customer: 3, description: 'Office chair' },
  {
    amount: 3500,
    currency: 'usd',
    card: CARD.insufficientFunds,
    customer: 5,
    description: 'Notebook set',
  },
  {
    amount: 15999,
    currency: 'usd',
    card: CARD.mastercard,
    customer: 6,
    description: 'Monitor arm',
  },
  { amount: 4800, currency: 'jpy', card: CARD.visa, customer: 4, description: 'Desk lamp' },
  { amount: 6400, currency: 'usd', card: CARD.visa, customer: 7, description: 'Keyboard' },
  { amount: 1200, currency: 'usd', card: CARD.expired, customer: 1, description: 'Stickers' },
  { amount: 89900, currency: 'inr', card: CARD.mastercard, customer: 0, description: 'Webcam' },
  { amount: 27500, currency: 'usd', card: CARD.visa, customer: 2, description: 'Team seats' },
  { amount: 999, currency: 'usd', card: CARD.visa, customer: 5, description: 'Phone stand' },
  { amount: 12000, currency: 'jpy', card: CARD.mastercard, customer: 6, description: 'Tea set' },
  { amount: 5400, currency: 'usd', card: CARD.visa, customer: 0, description: 'Desk mat' },
];

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

async function call<T = Record<string, unknown>>(
  method: string,
  path: string,
  token: string,
  body?: unknown,
  idempotent = false,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotent) headers['Idempotency-Key'] = randomUUID();
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json: unknown = res.status === 204 ? {} : await res.json();
  if (!res.ok) throw new HttpError(res.status, json);
  return json as T;
}

async function signIn(): Promise<{ token: string; created: boolean }> {
  try {
    const r = await call<{ token: string }>('POST', '/auth/register', '', {
      name: 'Acme Demo Store',
      email: EMAIL,
      password: PASSWORD,
    });
    return { token: r.token, created: true };
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 409) throw err;
    const r = await call<{ token: string }>('POST', '/auth/login', '', {
      email: EMAIL,
      password: PASSWORD,
    });
    return { token: r.token, created: false };
  }
}

async function main(): Promise<void> {
  console.log(`Seeding ${API} (test mode, fake data only)`);
  const { token: session, created } = await signIn();
  if (!created) {
    const existing = await call<{ data: unknown[] }>('GET', '/v1/payment_intents?limit=1', session);
    if (existing.data.length) {
      console.log(`${EMAIL} already has payments; nothing to do.`);
      return;
    }
  }

  // Everything else goes through a secret key, exactly as a merchant's server would call us.
  const key = await call<{ secret: string }>('POST', '/dashboard/api-keys', session, {
    name: 'Demo server',
  });
  const sk = key.secret;

  const customers: string[] = [];
  for (const name of CUSTOMERS) {
    const email = `${name.toLowerCase().replace(/\s+/g, '.')}@example.test`;
    const c = await call<{ id: string }>('POST', '/v1/customers', sk, { name, email });
    customers.push(c.id);
  }

  const card = (number: string, customer: string) =>
    call<{ id: string }>('POST', '/v1/payment_methods', sk, {
      card: { number, exp_month: 12, exp_year: 2031, cvc: '123' },
      customer,
    });

  const succeeded: { id: string; amount: number; currency: string }[] = [];
  let declined = 0;
  for (const p of PAYMENTS) {
    const customer = customers[p.customer];
    const pm = await card(p.card, customer);
    const pi = await call<{ id: string }>('POST', '/v1/payment_intents', sk, {
      amount: p.amount,
      currency: p.currency,
      customer,
      payment_method: pm.id,
      description: p.description,
      metadata: { order_id: `ord_${1000 + succeeded.length + declined}` },
    });
    const result = await call<{ status: string }>(
      'POST',
      `/v1/payment_intents/${pi.id}/confirm`,
      sk,
      {},
      true,
    );
    if (result.status === 'succeeded') succeeded.push({ id: pi.id, ...p });
    else declined++;
  }

  // A decline followed by a successful retry with another card, on the same intent.
  const retryCustomer = customers[3];
  const retry = await call<{ id: string }>('POST', '/v1/payment_intents', sk, {
    amount: 7900,
    currency: 'usd',
    customer: retryCustomer,
    payment_method: (await card(CARD.insufficientFunds, retryCustomer)).id,
    description: 'Ergonomic footrest (retried with a second card)',
  });
  await call('POST', `/v1/payment_intents/${retry.id}/confirm`, sk, {}, true);
  const goodCard = await card(CARD.visa, retryCustomer);
  await call(
    'POST',
    `/v1/payment_intents/${retry.id}/confirm`,
    sk,
    { payment_method: goodCard.id },
    true,
  );

  // One abandoned checkout, and one left waiting for confirmation.
  const abandoned = await call<{ id: string }>('POST', '/v1/payment_intents', sk, {
    amount: 2200,
    currency: 'usd',
    customer: customers[7],
    description: 'Abandoned cart',
  });
  await call('POST', `/v1/payment_intents/${abandoned.id}/cancel`, sk, {}, true);
  await call('POST', '/v1/payment_intents', sk, {
    amount: 3100,
    currency: 'usd',
    customer: customers[2],
    payment_method: (await card(CARD.visa, customers[2])).id,
    description: 'Awaiting confirmation',
  });

  // Refunds: one full, two partial.
  const usd = succeeded.filter((p) => p.currency === 'usd');
  await call(
    'POST',
    '/v1/refunds',
    sk,
    { payment_intent: usd[1].id, reason: 'requested_by_customer' },
    true,
  );
  await call(
    'POST',
    '/v1/refunds',
    sk,
    { payment_intent: usd[0].id, amount: 2900, reason: 'requested_by_customer' },
    true,
  );
  await call(
    'POST',
    '/v1/refunds',
    sk,
    { payment_intent: usd[2].id, amount: 5000, reason: 'duplicate' },
    true,
  );

  // A payout of part of the USD balance (marked paid by the payout-settlement job).
  await call('POST', '/v1/payouts', sk, { amount: 30000, currency: 'usd' }, true);

  const balance = await call<{ available: { amount: number; currency: string }[] }>(
    'GET',
    '/v1/balance',
    sk,
  );
  console.log(
    [
      `Done: ${customers.length} customers, ${succeeded.length + 1} succeeded and ${declined} declined payments,`,
      `1 retried after a decline, 1 canceled, 1 awaiting confirmation, 3 refunds, 1 payout.`,
      `Available: ${balance.available.map((b) => `${b.amount} ${b.currency}`).join(', ')} (minor units).`,
      `Log in to the dashboard as ${EMAIL} / ${PASSWORD}`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
