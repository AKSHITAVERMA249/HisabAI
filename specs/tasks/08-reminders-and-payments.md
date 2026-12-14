# SPEC 08: Reminders and Payments — Task Checklist

## Milestone 1: Razorpay Feasibility, Checklist & Database Migration

- [x] Create `specs/tasks/08-reminders-and-payments.md` with checkboxes and Open Questions
- [x] Deliver `docs/razorpay-feasibility.md` (Route vs Partner sub-merchant onboarding, KYC, webhooks, settlement, fees, recommendation)
- [x] Create `supabase/migrations/20261214000007_reminders_and_payments.sql` (`business_reminder_settings`, `reminders`, `customer_reminder_preferences`, `reminder_logs`, `merchant_payment_accounts`, `payment_requests`, `payments`, `provider_webhook_events`, composite FKs, RLS)
- [x] Apply migration cleanly via `pnpm db:reset`

## Milestone 2: Shared Contracts, Env, Logger & Ledger Hook

- [x] Add `packages/shared/src/remindersPayments.ts` and export from `packages/shared/src/index.ts`
- [x] Add `PAYMENT_PROVIDER`, `PAYMENT_WEBHOOK_SECRET`, and `INTERNAL_REMINDERS_TOKEN` to `apps/api/src/config/env.ts`, `.env.example`, `.env`, `.github/workflows/ci.yml`, `logger.ts`, and unit/test fixtures
- [x] Update `ledgerService.recordPayment` to accept optional `paymentId` (written to `ledger_entries.payment_id`) and optional `client` / post-payment callback to cancel pending reminders

## Milestone 3: `PaymentProvider`, `MockProvider` & `PaymentService`

- [x] Create `apps/api/src/modules/payments/types.ts` (`PaymentProvider` interface)
- [x] Create `apps/api/src/modules/payments/mockProvider.ts` (`MockProvider` implementing HMAC-SHA256 webhook verification on raw body and link creation)
- [x] Create `apps/api/src/modules/payments/paymentService.ts` (merchant account linking, live-due `createPaymentRequest`, signature check + raw event dedup + merchant/amount verification + atomic capture -> ledger `PAYMENT` -> cancel reminders + separate settlement tracking)

## Milestone 4: Reminders Eligibility, Template Registry, Internal Route & Endpoints

- [x] Create `apps/api/src/modules/reminders/templateRegistry.ts` (approved templates + 24h service window rule)
- [x] Create `apps/api/src/modules/reminders/reminderService.ts` (opt-out keyword handler, eligibility check, pre-send live balance re-check, post-payment cancellation, auto-reminder runner)
- [x] Create `apps/api/src/middleware/requireInternalToken.ts` (`POST /api/internal/reminders/run` for n8n scheduling only)
- [x] Create `apps/api/src/routes/reminders.ts` (`GET/PATCH /api/reminders/settings`, `GET/POST /api/reminders`) and `apps/api/src/routes/payments.ts` (`GET/POST /api/payments/merchant-account`, `GET/POST /api/payments/requests`), extend `routes/webhooks.ts` (`POST /api/webhooks/payments/:provider`), and wire in `apps/api/src/app.ts`

## Milestone 5: WhatsApp Manual Reminder & Opt-Out Keyword Flows

- [x] Update `apps/api/src/modules/whatsapp/formatter.ts` with reminder confirmation, reminder sent, opt-out confirmation, and payment-link messages
- [x] Update `apps/api/src/modules/whatsapp/inboundProcessor.ts` to intercept customer `STOP` / `"band karo"` immediately (even before onboarding) and handle `"Ramesh ko reminder bhejo"` -> live balance -> `[Haan]`/`[Nahi]` -> send approved template + payment link

## Milestone 6: Acceptance Tests & Verification

- [x] Add `apps/api/src/__tests__/remindersAndPayments.integration.test.ts` (duplicate webhook dedup, bad signature rejected & logged, partial payment -> `PARTIALLY_PAID` + balance update, opted-out customer blocked, payment after reminder cancels pending reminders, amount/merchant mismatch flagged with zero ledger rows, separate settlement status, manual WhatsApp reminder flow, internal n8n scheduler token guard)
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` for reminder & payment tables
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` across all workspaces with 0 failures

## Open Questions (Resolved)

1. Live Razorpay Route/Partner HTTP adapter implementation awaits architectural review of `docs/razorpay-feasibility.md`; `PaymentProvider` + `MockProvider` are implemented in Spec 08.
2. Customers default to `whatsapp_opt_in = true` (while business automatic reminders are `OFF` by default), with immediate opt-out upon `STOP` / `"band karo"`.
