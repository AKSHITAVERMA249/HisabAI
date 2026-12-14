# SPEC 09: Dairy Module — Task Checklist

## Milestone 1: Checklist & Database Migration

- [x] Create `specs/tasks/09-dairy-module.md` with checkboxes
- [x] Create `supabase/migrations/20261214000008_dairy_module.sql` (`business_dairy_settings`, `milk_rates`, `milk_fat_snf_rates`, `milk_records`, `settlements`, composite FKs, unique constraints, RLS)
- [x] Apply migration cleanly via `pnpm db:reset`

## Milestone 2: Shared Contracts & Ledger Hooks

- [x] Add `packages/shared/src/dairy.ts` and export from `packages/shared/src/index.ts`
- [x] Extend `packages/shared/src/ai.ts` with `add_milk_record` (single + multi-customer) and `get_milk_summary`
- [x] Update `apps/api/src/modules/khata/ledgerService.ts` (`adjust` and `reverse` optional `client` support for atomic settlements)

## Milestone 3: Dairy Service, PDF Export, Middleware & Routes

- [x] Create `apps/api/src/middleware/requireBusinessType.ts` (`403` for shopkeepers on `/api/dairy/*`)
- [x] Create `apps/api/src/modules/dairy/dairyService.ts` (effective-dated flat rates, optional fat/SNF chart, fixed-point total computation, single/multi-entry session support, settlement generation & reversal)
- [x] Create `apps/api/src/modules/dairy/dairyPdfService.ts` (settlement PDF matching record totals)
- [x] Create `apps/api/src/routes/dairy.ts` and mount in `apps/api/src/app.ts`

## Milestone 4: AI Intents, Dairy Onboarding & WhatsApp Integration

- [x] Update `apps/api/src/modules/ai/prompts/intent-v1.ts` and `apps/api/src/modules/ai/geminiProvider.ts` for dairy intents
- [x] Update `apps/api/src/modules/onboarding/messages.ts`, `stateMachine.ts`, and `service.ts` for milk-first dairy onboarding
- [x] Update `apps/api/src/modules/whatsapp/formatter.ts` and `inboundProcessor.ts` (single + multi-customer confirmation, duplicate dedup, summary, shopkeeper gate)

## Milestone 5: Dashboard Dairy Views (`apps/web`)

- [x] Update `apps/web/src/lib/api.ts`, `i18n.tsx`, `components/AppLayout.tsx`, and `App.tsx` (`Dairy / Doodh` nav & lazy route)
- [x] Create `apps/web/src/pages/DairyPage.tsx` (entry grid, rate settings, daily collection, customer monthly totals, settlement view & PDF download)

## Milestone 6: Acceptance Tests & Verification

- [x] Add `apps/api/src/__tests__/dairy.integration.test.ts` and `apps/web/src/__tests__/DairyPage.test.tsx`
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` and `apps/api/src/__tests__/aiGolden.test.ts`
- [x] Run `pnpm format`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` across all workspaces with 0 failures
