# HisabAI

> _"Aapka Hisaab, Ab AI Ke Saath."_

HisabAI is a WhatsApp-first, AI-powered, multi-tenant digital khata SaaS for Indian shopkeepers and dairy farmers.

This repository implements the **HisabAI** modular monolith (`pnpm` workspace) across Specifications 01–10:

- `apps/api`: Node.js + Express + TypeScript + Zod + Pino backend API (Khata ledger, WhatsApp Cloud API, Gemini AI intent extraction, Reminders & Payments, Dairy module, Subscriptions/Metering, Admin APIs, Sentry/Observability)
- `apps/web`: React + Vite + TypeScript + Tailwind CSS v4 business dashboard (`app.hisabai.com`)
- `apps/admin`: React + Vite + TypeScript + Tailwind Super Admin console with mandatory TOTP MFA (`admin.hisabai.com`)
- `packages/shared`: Shared Zod schemas and TypeScript types (`@hisabai/shared`)
- `supabase`: Supabase CLI configuration and SQL migrations (`20261214000000`–`20261214000009`)
- `n8n`: Exportable scheduler workflows (HTTP-only with scoped token, zero DB credentials)
- `loadtests`: k6 load test scripts (`loadtests/webhook-and-ledger.js`)
- `docs`: [OpenAPI spec](docs/openapi.yaml), [Runbook](docs/runbook.md), [Env Guide](docs/env-guide.md), [Deployment Guide](docs/deployment-guide.md), [Backup & Restore Runbook](docs/backup-restore-runbook.md), and [Razorpay Feasibility](docs/razorpay-feasibility.md)

## Prerequisites

- **Node.js** `>= 24.0.0`
- **pnpm** `12.29.0` (Corepack or standalone)
- **Docker** (running, required by Supabase CLI for local Postgres/Supabase)

## Local Setup

### 1. Install dependencies

```bash
pnpm install
```

### 2. Start local Supabase

```bash
pnpm db:start
```

### 3. Configure environment files

Copy the example files:

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
```

Inspect local Supabase connection values and keys:

```bash
pnpm exec supabase status -o env
```

Map the printed values into your `.env` files:

- **`apps/api/.env`**:
  - `DATABASE_URL` <- `DB_URL`
  - `SUPABASE_URL` <- `API_URL`
  - `SUPABASE_ANON_KEY` <- `ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` <- `SERVICE_ROLE_KEY`
- **`apps/web/.env`**:
  - `VITE_SUPABASE_URL` <- `API_URL`
  - `VITE_SUPABASE_ANON_KEY` <- `ANON_KEY`
  - `VITE_API_BASE_URL` <- `http://localhost:3001`

> **Security Warning**: `SUPABASE_SERVICE_ROLE_KEY` grants full administrative bypass over Row-Level Security (RLS). It must live **only** in `apps/api/.env` (server-side environment) and must **never** be placed in `apps/web/.env`, frontend source files, logs, or version control.

## Development & Verification Commands

```bash
# Start both apps/api (http://localhost:3001) and apps/web (http://localhost:5173)
pnpm dev

# Verify API health against local Supabase
curl http://localhost:3001/health

# Run tests (Vitest in apps/api and apps/web)
pnpm test

# Lint and formatting checks
pnpm lint
pnpm format:check

# Typecheck across workspace
pnpm typecheck

# Build all packages and apps
pnpm build

# Security & secret leak checks
pnpm security:check
```

## Database Lifecycle Commands

```bash
pnpm db:start   # Start local Supabase containers
pnpm db:status  # Check status and print local URLs
pnpm db:reset   # Reset local database and re-run migrations
pnpm db:stop    # Stop local Supabase containers
```
