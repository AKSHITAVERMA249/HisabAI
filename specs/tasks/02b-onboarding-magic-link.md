# SPEC 02b: WhatsApp-Native Onboarding & Magic Link — Task Checklist

## Milestone 1: Task Checklist, Migration & Web SDK

- [x] Create `specs/tasks/02b-onboarding-magic-link.md` with checkboxes and Open Questions
- [x] Add `supabase/migrations/20261214000002_onboarding_and_magic_links.sql` (`onboarding_sessions`, `magic_link_tokens`, RLS enabled, zero client policies) and apply via `db:reset`
- [x] Install `@supabase/supabase-js` in `apps/web` (anon key client only)

## Milestone 2: Shared Schemas, API Env & Logger Redaction

- [x] Add `packages/shared/src/onboarding.ts` (`PhoneE164Schema`, `OnboardingStateSchema`, `OnboardingInputSchema`, `OnboardingReplySchema`, `ShopNameSchema`) and export from `packages/shared/src/index.ts`
- [x] Update `apps/api/.env.example`, `apps/api/src/config/env.ts`, and `.github/workflows/ci.yml` with `API_PUBLIC_URL`, `WEB_APP_URL`, and `MAGIC_LINK_RATE_LIMIT_*`
- [x] Mask `/api/auth/magic-link/:token` raw token segment in `apps/api/src/middleware/requestLogger.ts` and ensure phone numbers / raw tokens are redacted in Pino logs

## Milestone 3: Onboarding State Machine & Idempotent Completion

- [x] Create `apps/api/src/modules/onboarding/messages.ts` (centralized Hinglish copy) and `types.ts`
- [x] Create pure state machine `apps/api/src/modules/onboarding/stateMachine.ts` (`NEW -> ASK_SHOP_NAME -> ASK_BUSINESS_TYPE -> ASK_FIRST_ENTRY -> COMPLETED`)
- [x] Create thin persistence & orchestration `apps/api/src/modules/onboarding/service.ts` (existing user handling for 1 vs 2+ businesses, `"naya business"` flow, idempotent two-step auth + DB transaction completion)

## Milestone 4: Magic Link, Web Landing & Simulator

- [x] Create `apps/api/src/services/magicLink.ts` (`createMagicLink`, `consumeMagicLink` using SHA-256 hash, 15 min expiry, single-use transaction, Supabase session exchange)
- [x] Create `apps/api/src/routes/auth.ts` (`GET /api/auth/magic-link/:token` with dedicated rate limiter and generic error redirect) and wire into `apps/api/src/app.ts`
- [x] Add `apps/web/src/lib/supabase.ts` and update `LoginPage.tsx` (magic-link landing, session storage, redirect to `/dashboard`, generic error banner) and `DashboardPage.tsx`
- [x] Create `scripts/onboard-simulate.ts` and root `onboard:simulate` script

## Milestone 5: Tests & Verification

- [x] Add pure state machine tests (`apps/api/src/__tests__/onboardingStateMachine.test.ts`)
- [x] Add onboarding completion, retry, existing-user, and log-redaction integration tests (`apps/api/src/__tests__/onboarding.integration.test.ts`)
- [x] Add magic link integration tests including 15-min fake timer expiry, single-use, tampered token, hash-only DB check, and rate limit (`apps/api/src/__tests__/magicLink.integration.test.ts`)
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` verifying `onboarding_sessions` and `magic_link_tokens` are unreadable/unwritable by `anon` and `authenticated`
- [x] Update `apps/web/src/__tests__/LoginPage.test.tsx` and verify `buildSecrets.test.ts` passes
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and verify `scripts/onboard-simulate.ts`

## Open Questions

1. **Phone-only Supabase session minting**: Supabase `auth.admin.generateLink({ type: 'magiclink', email })` requires an email address on the auth user. SPEC 02b sets a deterministic internal placeholder email (`wa_<digits>@auth.hisabai.local`, `email_confirm: true`) alongside `phone` + `phone_confirm: true` so `GET /api/auth/magic-link/:token` can mint a real Supabase session without OTP.
2. **Existing 1-business user greeting**: When an already-registered 1-business user sends `"Hi"`, the service returns their business context plus a fresh magic link so they can open `/dashboard` right away.
3. **2+ business selection persistence**: Returning a numbered selection prompt for 2+ business users is included here; persisting the chosen active business is deferred to Spec 04 per spec.
