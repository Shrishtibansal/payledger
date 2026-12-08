# PayLedger

> **TEST MODE: no real money moves.** Every card, customer and payment here is fake.

**A payments API where money is a double-entry ledger, every request is idempotent, and 100 parallel requests cannot create a double charge.**

PayLedger is a Stripe-style payments platform built to show the hard backend problems of moving money: never losing or duplicating it, behaving correctly under concurrency, reliable webhooks, and recovering safely from crashes.

> Status: under construction, built phase by phase (see [docs/SPEC.md](docs/SPEC.md) §17). This README grows with each phase.

## Stack

NestJS 11 · TypeScript (strict) · PostgreSQL · TypeORM (explicit migrations) · React 18 + Vite + Tailwind · Jest + Supertest against a real Postgres · GitHub Actions.

## Local setup

Requirements: Node 20+ (24 recommended) and PostgreSQL 16+.

```bash
npm install
cp apps/api/.env.example apps/api/.env      # then set JWT_SECRET
npm run db:setup -w apps/api                # creates roles payledger_owner/payledger_app and the dev + test databases
npm run migration:run -w apps/api           # dev database
npm run migration:run -w apps/api -- --test # test database
npm run dev:api                             # http://localhost:3000  (Swagger: /docs)
npm run dev:web                             # http://localhost:5173
```

## Tests

```bash
npm run test:unit -w apps/api   # no database
npm run test:int  -w apps/api   # real PostgreSQL (payledger_test)
```

## Documentation

- [Full specification](docs/SPEC.md)
- [Architecture decisions](docs/DECISIONS.md)
- [Phase notes with interview Q&A](docs/phase-notes/)
