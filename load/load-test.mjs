#!/usr/bin/env node
/**
 * PayLedger load test. TEST MODE ONLY: fake cards, no real money.
 *
 * Plain Node 20+ (built-in fetch), no dependencies. It measures latency AND checks that money
 * stayed correct under load:
 *   1. CONCURRENCY workers run the full payment flow for DURATION seconds
 *      (card → payment intent → confirm with an Idempotency-Key); ~5% use a declining card,
 *      ~10% replay their confirm with the same key (must return the same answer, no new charge).
 *   2. A race: RACE parallel confirms with DIFFERENT keys on ONE intent (exactly one may win).
 *   3. Money checks: the merchant's balance equals the sum of the nets of succeeded payments;
 *      if ADMIN_EMAIL/ADMIN_PASSWORD are set, a reconciliation run must pass.
 *
 *   API_URL=http://localhost:3000 DURATION=30 CONCURRENCY=20 node load/load-test.mjs
 *
 * The API's per-key rate limit (default 100/min) must be raised for a load test:
 * RATE_LIMIT_PER_MINUTE=1000000. Exit code 1 if any money check fails.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const DURATION = Number(process.env.DURATION ?? 30);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 20);
const RACE = Number(process.env.RACE ?? 50);
const REPORT = process.env.REPORT;

const GOOD = '4242424242424242';
const DECLINE = '4000000000000002';

const latencies = new Map(); // label -> ms[]
const statuses = new Map(); // "label status" -> count
const unexpected = [];

async function call(label, method, path, token, body, idempotencyKey) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const started = performance.now();
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  const ms = performance.now() - started;
  if (!latencies.has(label)) latencies.set(label, []);
  latencies.get(label).push(ms);
  const key = `${label} ${res.status}`;
  statuses.set(key, (statuses.get(key) ?? 0) + 1);
  return { status: res.status, body: json, replayed: res.headers.get('idempotent-replayed') };
}

async function setup() {
  const email = `load-${Date.now()}@example.test`;
  const reg = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Load Test Ltd', email, password: 'load-test-password' }),
  }).then((r) => r.json());
  const key = await fetch(`${API}/dashboard/api-keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` },
    body: JSON.stringify({ name: 'load test' }),
  }).then((r) => r.json());
  if (!key.secret) throw new Error(`setup failed: ${JSON.stringify(key)}`);
  return key.secret;
}

/** One checkout: card, intent, confirm. Returns the net amount if it succeeded. */
async function checkout(sk, i) {
  const card = i % 20 === 7 ? DECLINE : GOOD;
  const amount = 500 + ((i * 7919) % 50_000); // 5.00 .. 504.99 usd, deterministic spread
  const pm = await call('create card', 'POST', '/v1/payment_methods', sk, {
    card: { number: card, exp_month: 12, exp_year: 2031, cvc: '123' },
  });
  const pi = await call('create intent', 'POST', '/v1/payment_intents', sk, {
    amount,
    currency: 'usd',
    payment_method: pm.body.id,
  });
  const key = randomUUID();
  const confirmed = await call(
    'confirm',
    'POST',
    `/v1/payment_intents/${pi.body.id}/confirm`,
    sk,
    {},
    key,
  );
  if (i % 10 === 3) {
    // A client retry after a "timeout": same key, must replay the stored answer.
    const replay = await call(
      'confirm replay',
      'POST',
      `/v1/payment_intents/${pi.body.id}/confirm`,
      sk,
      {},
      key,
    );
    if (
      replay.replayed !== 'true' ||
      replay.status !== confirmed.status ||
      JSON.stringify(replay.body) !== JSON.stringify(confirmed.body)
    ) {
      unexpected.push(`replay of ${pi.body.id} differed from the original answer`);
    }
  }
  if (confirmed.status !== 200) unexpected.push(`confirm ${pi.body.id} → HTTP ${confirmed.status}`);
  return confirmed.body.status === 'succeeded' ? confirmed.body.net_amount : 0;
}

async function race(sk) {
  const pm = await call('create card', 'POST', '/v1/payment_methods', sk, {
    card: { number: GOOD, exp_month: 12, exp_year: 2031, cvc: '123' },
  });
  const pi = await call('create intent', 'POST', '/v1/payment_intents', sk, {
    amount: 10_000,
    currency: 'usd',
    payment_method: pm.body.id,
  });
  const results = await Promise.all(
    Array.from({ length: RACE }, () =>
      call(
        'race confirm',
        'POST',
        `/v1/payment_intents/${pi.body.id}/confirm`,
        sk,
        {},
        randomUUID(),
      ),
    ),
  );
  const ok = results.filter((r) => r.status === 200).length;
  const conflicts = results.filter((r) => r.status === 409).length;
  const final = await call('get intent', 'GET', `/v1/payment_intents/${pi.body.id}`, sk);
  return { ok, conflicts, other: RACE - ok - conflicts, net: final.body.net_amount ?? 0 };
}

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  console.log(
    `Load test against ${API}: ${CONCURRENCY} workers for ${DURATION}s (test mode, fake cards)`,
  );
  const sk = await setup();
  const deadline = Date.now() + DURATION * 1000;
  let next = 0;
  let checkouts = 0;
  let expectedNet = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (Date.now() < deadline) {
        const i = next++;
        try {
          // Not `expectedNet += await checkout()`: that reads expectedNet BEFORE the await, so
          // concurrent workers would overwrite each other's additions (a lost update).
          const net = await checkout(sk, i);
          expectedNet += net;
          checkouts++;
        } catch (err) {
          unexpected.push(`checkout ${i}: ${err.message}`);
        }
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;

  const r = await race(sk);
  expectedNet += r.net;

  const balance = await call('balance', 'GET', '/v1/balance', sk);
  const available = balance.body.available.find((b) => b.currency === 'usd')?.amount ?? 0;

  let reconciliation = 'skipped (set ADMIN_EMAIL and ADMIN_PASSWORD)';
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const login = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: process.env.ADMIN_EMAIL,
        password: process.env.ADMIN_PASSWORD,
      }),
    }).then((x) => x.json());
    const run = await call('reconciliation', 'POST', '/admin/reconciliation/run', login.token);
    const failed = (run.body.checks ?? []).filter((c) => !c.passed).map((c) => c.name);
    reconciliation =
      run.body.status === 'passed' ? 'passed (7/7 checks)' : `FAILED: ${failed.join(', ')}`;
  }

  const checks = [
    [
      'Balance = sum of nets of succeeded payments',
      available === expectedNet,
      `${available} = ${expectedNet}`,
    ],
    [
      'Race: exactly one confirm won',
      r.ok === 1 && r.other === 0,
      `${r.ok} × 200, ${r.conflicts} × 409, ${r.other} other`,
    ],
    [
      'No unexpected responses',
      unexpected.length === 0,
      unexpected.length ? unexpected.slice(0, 3).join('; ') : 'none',
    ],
    ['Reconciliation', !reconciliation.startsWith('FAILED'), reconciliation],
  ];

  const rows = [...latencies.entries()]
    .filter(([label]) => !['balance', 'reconciliation', 'get intent'].includes(label))
    .map(([label, values]) => {
      const s = [...values].sort((a, b) => a - b);
      const f = (v) => `${v.toFixed(0)} ms`;
      return `| ${label} | ${s.length} | ${f(pct(s, 50))} | ${f(pct(s, 95))} | ${f(pct(s, 99))} | ${f(s[s.length - 1])} |`;
    });

  const report = [
    `## Load test: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    `- Target: \`${API}\`, ${CONCURRENCY} concurrent workers, ${DURATION} s`,
    `- Completed checkouts: **${checkouts}** (${(checkouts / seconds).toFixed(1)} per second; each = 3 requests, plus replays)`,
    `- HTTP status counts: ${[...statuses.entries()].map(([k, v]) => `${k}: ${v}`).join(', ')}`,
    '',
    '| Request | Count | p50 | p95 | p99 | max |',
    '|---|---:|---:|---:|---:|---:|',
    ...rows,
    '',
    '| Money check | Result | Detail |',
    '|---|---|---|',
    ...checks.map(([name, ok, detail]) => `| ${name} | ${ok ? 'PASS' : 'FAIL'} | ${detail} |`),
    '',
  ].join('\n');
  console.log(report);
  if (REPORT) writeFileSync(REPORT, report);
  if (checks.some(([, ok]) => !ok)) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
