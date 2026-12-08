import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

/**
 * The OpenAPI document served at /docs (Section 16).
 *
 * Controllers and DTOs describe their own fields. What is the same for every endpoint lives here
 * instead of being repeated on ~40 handlers: the error shape and which errors can happen, the
 * Idempotency-Key header, and a one-line summary per operation.
 */

/** Routes that require an Idempotency-Key (they move money). Others accept one optionally. */
const IDEMPOTENCY_REQUIRED = new Set([
  'post /v1/payment_intents/{id}/confirm',
  'post /v1/refunds',
  'post /v1/payouts',
]);
const IDEMPOTENCY_OPTIONAL = new Set([
  'post /v1/customers',
  'post /v1/payment_intents',
  'post /v1/payment_intents/{id}/cancel',
]);

const SUMMARIES: Record<string, string> = {
  'post /auth/register': 'Create a merchant account (returns a dashboard token)',
  'post /auth/login': 'Log in to the dashboard',
  'get /me': 'The logged-in merchant',
  'get /dashboard/api-keys': 'List secret keys (redacted)',
  'post /dashboard/api-keys': 'Create a secret key (the secret is returned once)',
  'delete /dashboard/api-keys/{id}': 'Revoke a secret key',
  'get /dashboard/api-logs': 'Recent API requests made with your keys',
  'get /v1/account': 'Your account',
  'post /v1/customers': 'Create a customer',
  'get /v1/customers': 'List customers',
  'get /v1/customers/{id}': 'Retrieve a customer',
  'post /v1/payment_methods': 'Tokenize a TEST card (the number is never stored)',
  'post /v1/payment_intents': 'Create a payment intent',
  'get /v1/payment_intents': 'List payment intents',
  'get /v1/payment_intents/{id}': 'Retrieve a payment intent',
  'post /v1/payment_intents/{id}/confirm': 'Confirm: charge the card and post the capture',
  'post /v1/payment_intents/{id}/cancel': 'Cancel a payment intent that has not succeeded',
  'post /v1/refunds': 'Refund all or part of a succeeded payment',
  'get /v1/refunds': 'List refunds',
  'get /v1/refunds/{id}': 'Retrieve a refund',
  'post /v1/payouts': 'Pay out available balance (checked under lock)',
  'get /v1/payouts': 'List payouts',
  'get /v1/payouts/{id}': 'Retrieve a payout',
  'get /v1/balance': 'Available balance per currency, read from the ledger',
  'get /v1/balance_transactions': 'Every change to your balance, with a running balance',
  'get /v1/events': 'List events',
  'get /v1/events/{id}': 'Retrieve an event',
  'post /v1/webhook_endpoints': 'Add a webhook endpoint (the signing secret is returned once)',
  'get /v1/webhook_endpoints': 'List webhook endpoints',
  'get /v1/webhook_endpoints/{id}': 'Retrieve a webhook endpoint',
  'patch /v1/webhook_endpoints/{id}': 'Update events, URL or enable/disable',
  'delete /v1/webhook_endpoints/{id}': 'Delete a webhook endpoint',
  'post /v1/webhook_endpoints/{id}/test': 'Send a test.webhook event',
  'get /v1/webhook_endpoints/{id}/deliveries': 'Delivery attempts for an endpoint',
  'post /v1/webhook_deliveries/{id}/retry': 'Queue a delivery again now',
  'get /admin/trial-balance': 'Platform trial balance per currency (admins)',
  'post /admin/reconciliation/run': 'Run the 7 reconciliation checks now (admins)',
  'get /admin/reconciliation/runs': 'Recent reconciliation runs (admins)',
  'get /dashboard/overview': 'Dashboard numbers: volume, success rate, totals',
  'get /dashboard/payments/{id}': 'A payment with its card, refunds, events and ledger lines',
  'post /dashboard/test-payment': 'Create and confirm a payment with a TEST card',
};

type Err = { status: number; code: string; type: string; message: string };
const E = {
  validation: {
    status: 400,
    type: 'invalid_request',
    code: 'parameter_invalid',
    message: 'amount must be a positive integer (minor units)',
  },
  unauthenticated: {
    status: 401,
    type: 'authentication_error',
    code: 'api_key_invalid',
    message: 'Invalid API key provided: sk_test_****Ab3d',
  },
  forbidden: {
    status: 403,
    type: 'authentication_error',
    code: 'forbidden',
    message: 'This action needs an admin account.',
  },
  notFound: {
    status: 404,
    type: 'invalid_request',
    code: 'resource_missing',
    message: "No such payment_intent: '9b2f0c1e-...'",
  },
  conflict: {
    status: 409,
    type: 'invalid_request',
    code: 'payment_intent_unexpected_state',
    message: 'You cannot confirm this PaymentIntent because it has a status of processing.',
  },
  idempotency: {
    status: 422,
    type: 'idempotency_error',
    code: 'idempotency_key_reuse',
    message:
      'This Idempotency-Key was already used with a different request. Use a new key for a new request.',
  },
  rateLimited: {
    status: 429,
    type: 'rate_limit_error',
    code: 'rate_limited',
    message: 'Too many requests. Slow down and retry later.',
  },
} satisfies Record<string, Err>;

function errorResponse(e: Err) {
  return {
    description: e.message,
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/Error' },
        example: {
          error: {
            type: e.type,
            code: e.code,
            message: e.message,
            request_id: 'req_4f1c2a9b0d3e5f6a7b8c9d0e',
          },
        },
      },
    },
  };
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('PayLedger API')
    .setDescription(
      [
        '**TEST MODE: no real money moves.** A Stripe-style payments API built on a double-entry ledger.',
        '',
        '- Amounts are integers in minor units (`1050` usd = $10.50; jpy has no minor unit).',
        '- `/v1` takes a secret key: `Authorization: Bearer sk_test_...`. Dashboard routes take the JWT from `/auth/login`.',
        '- Money-moving requests take an `Idempotency-Key` header; a retry with the same key replays the first answer byte for byte.',
        '- Errors always have the shape `{ "error": { "type", "code", "message", "param?", "request_id" } }`.',
        '- Lists are cursor-paginated, newest first: `limit` and `starting_after`, answer `{ object: "list", data, has_more }`.',
      ].join('\n'),
    )
    .setVersion('1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', description: 'sk_test_... API key' },
      'api-key',
    )
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'Dashboard JWT' }, 'dashboard')
    .build();
  const doc = SwaggerModule.createDocument(app, config);

  doc.components ??= {};
  doc.components.schemas ??= {};
  doc.components.schemas.Error = {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['type', 'code', 'message', 'request_id'],
        properties: {
          type: {
            type: 'string',
            enum: [
              'invalid_request',
              'authentication_error',
              'idempotency_error',
              'rate_limit_error',
              'api_error',
              'card_error',
            ],
          },
          code: { type: 'string', example: 'parameter_invalid' },
          message: { type: 'string' },
          param: { type: 'string', description: 'The request field at fault, when there is one' },
          request_id: {
            type: 'string',
            description: 'Also in the X-Request-Id header; quote it in support requests',
          },
        },
      },
    },
  };

  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of ['get', 'post', 'patch', 'delete'] as const) {
      const op = item[method];
      if (!op) continue;
      const key = `${method} ${path}`;
      op.summary ??= SUMMARIES[key];

      const errors: Err[] = [];
      const isPublic = path.startsWith('/health') || path.startsWith('/auth');
      if (!isPublic) errors.push(E.unauthenticated);
      if (path.startsWith('/admin')) errors.push(E.forbidden);
      if (op.requestBody || (op.parameters ?? []).some((p) => 'in' in p && p.in === 'query'))
        errors.push(E.validation);
      if (path.includes('{id}')) errors.push(E.notFound);
      if (path.startsWith('/v1')) errors.push(E.rateLimited);

      if (IDEMPOTENCY_REQUIRED.has(key) || IDEMPOTENCY_OPTIONAL.has(key)) {
        const required = IDEMPOTENCY_REQUIRED.has(key);
        op.parameters = [
          ...(op.parameters ?? []),
          {
            name: 'Idempotency-Key',
            in: 'header',
            required,
            description: required
              ? 'Required. A unique value per operation (a UUID). Retries with the same key replay the first answer and never charge twice. Kept for 24 hours.'
              : 'Optional. Makes a retry of this request safe. Kept for 24 hours.',
            schema: {
              type: 'string',
              maxLength: 255,
              example: '6f1c0b3e-2d4a-4e7b-9a52-0c1d2e3f4a5b',
            },
          },
        ];
        errors.push(E.idempotency, E.conflict);
      } else if (
        key === 'post /v1/payment_intents/{id}/cancel' ||
        key.startsWith('post /v1/webhook_deliveries')
      ) {
        errors.push(E.conflict);
      }

      for (const e of errors) op.responses[String(e.status)] ??= errorResponse(e);
    }
  }
  return doc;
}
