# SPEC 02a: Multi-tenant Core — Task Checklist

## Milestone 1: Task Tracking & API SDK

- [x] Create `specs/tasks/02a-multi-tenant-core.md` checklist and Open Questions
- [x] Add `@supabase/supabase-js` dependency to `apps/api`

## Milestone 2: Database Schema, Helpers & RLS (`supabase/migrations/`)

- [x] Create `supabase/migrations/20261214000001_multi_tenant_core.sql` (without editing `20261214000000_init_foundation.sql`)
- [x] Define enums (`business_type`, `business_status`, `business_role`, `membership_status`) and tables (`users_profile`, `businesses`, `business_members`, `audit_logs` + `(business_id, created_at)` index)
- [x] Implement `SECURITY DEFINER`, `STABLE`, locked `search_path` helpers: `is_business_member(uuid)` and `business_role(uuid)`
- [x] Enable RLS on all 4 tables, revoke `anon` privileges, restrict `users_profile` to own row, restrict `businesses`/`business_members` to `SELECT` by active members, restrict `audit_logs` `SELECT` to `owner`/`manager`, and enforce append-only on `audit_logs` via `REVOKE` + trigger

## Milestone 3: Shared Schemas (`packages/shared`)

- [x] Add `packages/shared/src/tenant.ts` with enum schemas, `UserProfileSchema`, `BusinessSchema`, `BusinessMembershipSummarySchema`, `MeResponseSchema`, `BusinessesListResponseSchema`, `BusinessDetailResponseSchema`, `BusinessIdParamSchema`, and strict `UpdateBusinessBodySchema`
- [x] Re-export tenant schemas from `packages/shared/src/index.ts` and build `@hisabai/shared`

## Milestone 4: API Auth, Tenant Middleware, Audit Service & Routes (`apps/api`)

- [x] Create `apps/api/src/lib/supabase.ts` (server-side Supabase admin client) and update logger redaction hygiene
- [x] Implement `requireAuth` middleware (validates Supabase JWT, attaches `req.user`)
- [x] Implement `resolveBusiness` middleware (reads business ID only from trusted `:id` param or `X-Business-Id` header, verifies active membership in DB, returns identical `403` for non-member and non-existent business, attaches `req.business` and `req.role`)
- [x] Implement `requireRole(...roles)` middleware (`403` when role not allowed)
- [x] Implement `auditLog` helper service (`apps/api/src/services/auditLog.ts`)
- [x] Implement `GET /api/me`, `GET /api/businesses`, `GET /api/businesses/:id`, and `PATCH /api/businesses/:id` (owner-only, `name`-only Zod validation, transactional update + audit log) and wire into `apps/api/src/app.ts` and `apps/api/src/index.ts`

## Milestone 5: Tests & CI Verification

- [x] Add SQL/RLS integration tests (`apps/api/src/__tests__/rls.integration.test.ts`) against local Supabase
- [x] Add API unit and integration tests (`apps/api/src/__tests__/tenant.test.ts`, `apps/api/src/__tests__/tenant.integration.test.ts`)
- [x] Verify `apps/web` secret-leakage grep test passes and no `service_role` reference exists under `apps/web`
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` against live local Supabase

## Open Questions

1. **`specs/00-constitution.md` path**: Referenced in kick-off prompt (`Read /specs/00-constitution.md`), not yet present in `specs/`. Following the 15 constitution rules from the project specification; confirm if `specs/00-constitution.md` should be added separately.
2. **`users_profile` self-update column scope**: SPEC 02a specifies `users_profile` RLS for `SELECT/UPDATE` own row (`id = auth.uid()`). Column-level protection of `phone_e164` (WhatsApp-verified in SPEC 02b) is deferred unless specified later.
3. **`business_members.user_id` FK target**: References `auth.users(id) ON DELETE CASCADE` (matching `users_profile.id`) so memberships remain cleanly decoupled from profile creation order.
4. **Membership statuses in `GET /api/me`**: Returns `status = 'active'` memberships (matching `is_business_member`).
