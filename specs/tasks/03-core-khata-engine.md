# SPEC 03: Core Khata Engine — Task Checklist

## Milestone 1: Task Checklist & Database Migration (`supabase/migrations/`)

- [x] Create `specs/tasks/03-core-khata-engine.md` with checkboxes and Open Questions
- [x] Add `supabase/migrations/20261214000003_core_khata_engine.sql` (`transaction_type` enum, `customers`, `transactions`, `ledger_entries`, composite FKs, `customer_balances` view, RLS, and append-only triggers)
- [x] Apply migration cleanly via `pnpm db:reset`

## Milestone 2: Shared Schemas & API Env (`packages/shared`, `apps/api`)

- [x] Add `'CONFLICT'` to `ApiErrorCodeSchema` in `packages/shared/src/errors.ts`
- [x] Add `packages/shared/src/khata.ts` (exact 2-decimal money schemas without floats, customer/transaction/ledger/daily-summary schemas) and export from `packages/shared/src/index.ts`
- [x] Add `MAX_TRANSACTION_AMOUNT_INR` (default `1000000`) to `apps/api/src/config/env.ts` and `apps/api/.env.example`

## Milestone 3: Pure TS Services (`apps/api/src/modules/khata/`)

- [x] Create `apps/api/src/modules/khata/normalize.ts` (Hindi/Hinglish name normalization, exact paise math, `Asia/Kolkata` date boundaries)
- [x] Create `apps/api/src/modules/khata/customerService.ts` (create, fuzzy Hindi/Hinglish search returning all matches, getById, update, archive with non-zero balance guard + owner confirmation + audit log)
- [x] Create `apps/api/src/modules/khata/ledgerService.ts` (addCredit, recordPayment, recordSale with documented semantics, owner/manager-only adjust with reason + audit log, single-use same-business reverse with audit log, getBalance, getStatement, getDailySummary in IST, transactional idempotency_key)

## Milestone 4: API Routes (`apps/api/src/routes/`)

- [x] Create `apps/api/src/routes/customers.ts` (`POST/GET/PATCH /api/customers`, `GET /api/customers/:id`)
- [x] Create `apps/api/src/routes/transactions.ts` (`POST/GET /api/transactions`, `POST /api/transactions/:id/reverse`)
- [x] Create `apps/api/src/routes/ledger.ts` (`GET /api/ledger/summary`, `GET /api/ledger/:customerId`, `GET /api/reports/daily`)
- [x] Wire routers into `apps/api/src/app.ts` reusing `requireAuth`, `resolveBusiness`, `requireRole`, and `auditLog` unchanged

## Milestone 5: Tests & Verification

- [x] Add unit tests (`apps/api/src/__tests__/khataUnit.test.ts`) for name normalization, exact money validation, and midnight IST date math
- [x] Add integration tests (`apps/api/src/__tests__/khata.integration.test.ts`) for credit/payment balance, idempotency, DB append-only trigger, staff adjustment denial, ambiguous `"Ramesh"` search, archive guard, double & cross-tenant reversal, midnight IST summary, composite FK SQL violation, and 20-way concurrent payments
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` for `customers`, `transactions`, `ledger_entries`, and `customer_balances`
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` against live local Supabase

## Open Questions

1. **`POST /api/transactions/:id/reverse` role scope**: Restricted to `'owner'` and `'manager'` (matching `ADJUSTMENT`).
2. **Walk-in cash `SALE`**: `customer_id` is optional on cash `SALE` (no `ledger_entries` row; counted in `total_sales`) and required on `CREDIT`, `PAYMENT`, and `ADJUSTMENT`.
3. **`SALE` reversal**: Reversing a `SALE` inserts a `REVERSAL` transaction with no `ledger_entries` row and deducts the reversed sale amount from `total_sales` in `getDailySummary`.
4. **Customer `phone` normalization**: 10-digit Indian mobile numbers (`9876543210`) normalize to `+919876543210`, alongside standard E.164 `+...` numbers.
