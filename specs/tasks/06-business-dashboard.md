# SPEC 06: Business Dashboard — Task Checklist

## Milestone 1: Setup & Dependencies

- [x] Create `specs/tasks/06-business-dashboard.md` with checkboxes and Open Questions
- [x] Install `pdfkit`, `@types/pdfkit`, `unpdf` in `apps/api`; `recharts` and `@playwright/test` in `apps/web`

## Milestone 2: Shared Schemas & Backend API (`packages/shared`, `apps/api`)

- [x] Extend `packages/shared/src/tenant.ts` (`UpdateMeBodySchema`, `BusinessMemberItemSchema`, `BusinessMembersResponseSchema`) and `packages/shared/src/khata.ts` (customer filter/pagination, enriched transaction list, trend, monthly, outstanding, statement PDF queries)
- [x] Add `PATCH /api/me` and `GET /api/businesses/:id/members`
- [x] Enhance `customerService.search` and `ledgerService.listTransactions` with pagination, filters, `customer_name`, and `is_reversed`
- [x] Add `ledgerService.getMonthlySummary`, `getTrend`, and `getOutstandingReport` plus `GET /api/reports/monthly`, `GET /api/reports/trend`, `GET /api/reports/outstanding`
- [x] Create `apps/api/src/modules/khata/reportPdfService.ts` (`pdfkit`) and add `GET /api/reports/statement.pdf`, `daily.pdf`, `monthly.pdf`, `outstanding.pdf`

## Milestone 3: Web Core, Auth, i18n & Layout (`apps/web`)

- [x] Add Hinglish/English dictionary & toggle context (`apps/web/src/lib/i18n.tsx`) synced with `PATCH /api/me`
- [x] Add INR/IST formatting helpers (`apps/web/src/lib/format.ts`) and API client (`apps/web/src/lib/api.ts`) with `Authorization` + `X-Business-Id` (zero direct Supabase DB writes)
- [x] Add `AuthProvider` (`apps/web/src/lib/auth.tsx`) with session handling and multi-business switcher
- [x] Update `LoginPage.tsx` (WhatsApp magic-link landing, no password inputs, no email placeholder form) and `App.tsx` with `React.lazy` code-split routes and responsive `AppLayout` + skeletons

## Milestone 4: Dashboard, Khata, Reports & Settings Pages

- [x] Build `DashboardPage.tsx` (today KPIs, lazy Recharts Daily/Monthly `TrendChart`, quick actions, recent transactions)
- [x] Build `CustomersPage.tsx` (search, balance/archive filters, pagination, Add/Edit customer modal)
- [x] Build `CustomerProfilePage.tsx` (customer header + balance, quick ledger entry modal, date-filtered statement, PDF download)
- [x] Build `TransactionsPage.tsx` (filters, pagination, reversal badges, role-gated `Reverse` modal with reason + `ADJUSTMENT` hidden for `staff`)
- [x] Build `ReportsPage.tsx` (Daily, Monthly, Outstanding, Customer Statement tabs + server-side PDF export)
- [x] Build `SettingsPage.tsx` (business profile with owner-only edit, WhatsApp linked phone, language toggle, staff list with roles)

## Milestone 5: Verification & Quality Gates

- [x] Add API integration tests (`apps/api/src/__tests__/dashboardApi.integration.test.ts`: WhatsApp tx parity, role enforcement, cross-tenant isolation, parsed PDF statement matching ledger totals)
- [x] Add/update web Vitest component tests (`LoginPage.test.tsx`, `FormsAndRoles.test.tsx`, `buildSecrets.test.ts`)
- [x] Add and run Playwright E2E test (`apps/web/e2e/dashboard.spec.ts`: magic link -> add customer -> add credit -> see balance)
- [x] Run Lighthouse mobile audit on production preview (verify Mobile Performance ≥ 80)
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` with 0 failures

## Open Questions (Resolved)

1. WhatsApp inbound processor left untouched for Spec 06 (magic links continue to be minted by existing `magicLinkService` / Spec 02b flow).
2. Unused Spec 01 email placeholder input removed from `/login` so `/login` is strictly the WhatsApp magic-link landing screen.
