# SPEC 10: SaaS Readiness — Task Checklist

## Milestone 1: Schema Migration & Shared Contracts

- [x] Create `specs/tasks/10-saas-readiness.md` with checkboxes and Open Questions
- [x] Create `supabase/migrations/20261214000009_plans_subscriptions_usage.sql` (`plans`, `subscriptions`, `usage_counters`, seed plans, RLS) and apply via `pnpm db:reset`
- [x] Create `packages/shared/src/subscriptions.ts` and export from `packages/shared/src/index.ts`

## Milestone 2: Subscriptions, Usage Metering, Billing Stub & Middleware

- [x] Create `apps/api/src/modules/billing/types.ts` and `stubBillingProvider.ts` (`BillingProvider` interface + stub checkout/webhook)
- [x] Create `apps/api/src/modules/subscriptions/subscriptionService.ts` (trial defaults, entitlement check, atomic monthly metering with 80% soft warning & 100% block, expiry notification runner)
- [x] Create `apps/api/src/middleware/requireEntitlement.ts` (block expired writes while permitting balance/ledger reads)
- [x] Update `apps/api/src/modules/onboarding/service.ts` to seed default free-trial subscription on onboarding
- [x] Update `apps/api/src/modules/whatsapp/inboundProcessor.ts` and `formatter.ts` for expiry/80%/100% metering messages & read-only grace mode
- [x] Create `apps/api/src/routes/subscriptions.ts` (`/api/subscriptions/*`, `/api/internal/subscriptions/expiry-run`) and `n8n/workflows/subscription-expiry-schedule.json`

## Milestone 3: Observability, Rate Limits & Security Hardening

- [x] Add `SENTRY_DSN`, `WEBHOOK_RATE_LIMIT_WINDOW_MS`, `WEBHOOK_RATE_LIMIT_MAX_REQUESTS`, `BILLING_PROVIDER` to `apps/api/src/config/env.ts`, `.env.example`, `.env`, `.github/workflows/ci.yml`
- [x] Create `apps/api/src/lib/observability.ts` (optional Sentry error capture + structured alert evaluation) and hook into `errorHandler.ts` & `routes/admin.ts` (`GET /api/admin/alerts`)
- [x] Add dedicated webhook rate limiter in `apps/api/src/app.ts`
- [x] Create `scripts/security-check.mjs` + `pnpm security:check` + CI dependency audit / RLS / secrets check

## Milestone 4: Load Testing, Backup Drill, Docs & Deploy Configs

- [x] Create `loadtests/webhook-and-ledger.js` (k6 script for 50 concurrent webhooks + ledger writes, p95 target)
- [x] Create `docs/backup-restore-runbook.md` and `scripts/backup-restore-drill.sh` and execute restore drill against local Supabase
- [x] Create `docs/openapi.yaml`, `docs/env-guide.md`, `docs/runbook.md`, `docs/deployment-guide.md`, and update `README.md`
- [x] Add deployment manifests (`apps/api/Dockerfile`, `render.yaml`, `apps/web/vercel.json`, `apps/admin/vercel.json`)

## Milestone 5: End-to-End Verification

- [x] Create `apps/api/src/__tests__/saasReadiness.integration.test.ts` (expired read-only + renewal notice, 80%/100% metering, stub checkout, internal expiry runner, 50 concurrent webhooks concurrency/p95, operational alerts)
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` for `plans`, `subscriptions`, and `usage_counters`
- [x] Run `pnpm security:check`, `pnpm format`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` across all workspaces

## Open Questions

1. No standalone PRD file defining "section 21" exists inside the repository; the end-to-end suite verifies all Specs 01–10 acceptance flows as a cohesive platform lifecycle.
2. External cloud hosts (Vercel, Render/Railway, Supabase Prod, hosted n8n, Sentry org) are configured via checked-in manifests and docs; live cloud provisioning requires builder credentials.
