# SPEC 07: Super Admin Dashboard — Task Checklist

## Milestone 1: Setup, TOTP MFA Config & Database Migration

- [x] Create `specs/tasks/07-super-admin.md` with checkboxes and Open Questions
- [x] Enable Supabase TOTP MFA in `supabase/config.jsonc` (`enroll_enabled = true`, `verify_enabled = true`)
- [x] Create `supabase/migrations/20261214000006_platform_admin.sql` (`platform_admins`, `support_access_grants`, `users_profile.disabled_at`, RLS)
- [x] Restart/reset local Supabase so TOTP MFA config & migration are active

## Milestone 2: Shared Contracts, JWT `aal2` Check & `requirePlatformAdmin`

- [x] Add `packages/shared/src/admin.ts` and export from `packages/shared/src/index.ts`
- [x] Update `apps/api/src/lib/supabase.ts` (`AuthenticatedUser.aal`), `requireAuth.ts` (`disabled_at` check), `services/magicLink.ts` (block disabled users)
- [x] Create `apps/api/src/middleware/requirePlatformAdmin.ts` (`aal === 'aal2'` + active `platform_admins` role check)
- [x] Update `CORS_ALLOWED_ORIGINS` default & `.env.example` / `.github/workflows/ci.yml` to include `http://localhost:5175`

## Milestone 3: Admin Service, `/api/admin/*` Routes & WhatsApp Suspension Guard

- [x] Add suspended-business & disabled-user guards to `inboundProcessor.ts` and `formatter.ts`
- [x] Create `apps/api/src/modules/admin/adminService.ts` (overview aggregates, tenants list/suspend/activate, users list/disable/enable, AI & WhatsApp metrics, audit logs viewer, support grants CRUD, grant-gated read-only customer/ledger inspection with denied & granted audit logging)
- [x] Create `apps/api/src/routes/admin.ts` and mount `/api/admin` in `apps/api/src/app.ts`

## Milestone 4: Separate `apps/admin` App & Mandatory TOTP MFA Gate

- [x] Create `@hisabai/admin` Vite + React + Tailwind workspace (`apps/admin/`, dev port `5175`, `.env.example`, `.env`, `vitest.config.ts`)
- [x] Add `apps/admin/src/lib/api.ts`, `supabase.ts`, `auth.tsx` (mandatory `aal2` TOTP MFA enforcement), `LoginPage.tsx` (password sign-in + TOTP enroll/verify), `AppLayout.tsx`, `App.tsx`

## Milestone 5: Super Admin Console Pages

- [x] Build `OverviewPage.tsx` (business/user/tx counts, WhatsApp stats, AI tokens & cost, DB health)
- [x] Build `TenantsPage.tsx` (search/filters, metadata & usage, `super_admin` suspend/activate, grant support access, grant-gated read-only Khata inspection)
- [x] Build `UsersPage.tsx`, `AiUsagePage.tsx`, `WhatsAppLogsPage.tsx`, `GrantsPage.tsx`, `AuditLogsPage.tsx`

## Milestone 6: Tests & Quality Verification

- [x] Add `apps/api/src/__tests__/adminApi.integration.test.ts` (non-admin 403 on all `/api/admin/*`, `aal1` without MFA rejected vs real TOTP `aal2` accepted, tenant suspend blocks WhatsApp, private financial read without grant denied + logged vs with grant allowed + logged, user disable)
- [x] Add `apps/admin` Vitest component & secret-guard tests (`AdminAuthAndMfa.test.tsx`, `AdminPages.test.tsx`, `buildSecrets.test.ts`)
- [x] Update `package.json` (`dev` / `dev:admin`) and `.github/workflows/ci.yml` (`VITE_SUPABASE_*` & `CORS_ALLOWED_ORIGINS`)
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and verify clean git commits

## Open Questions (Resolved)

1. **`super_admin` vs `support`**: `super_admin` suspends/activates tenants, disables/enables users, and grants/revokes `support_access_grants`; `support` inspects metadata, logs, and grant-gated customer/ledger reads. Both require `aal2` MFA.
2. **`apps/admin` isolation**: Independent workspace package `@hisabai/admin` (`apps/admin/`) deployed separately at `admin.hisabai.com`.
