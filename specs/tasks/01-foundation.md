# SPEC 01: Foundation — Task Checklist

## Milestone M1: Monorepo Root, Shared Package, Supabase, CI & Docs

- [x] Initialize root `pnpm` workspace (`package.json`, `pnpm-workspace.yaml` with `allowBuilds`, `tsconfig.base.json`)
- [x] Configure root ESLint v9 flat config (`eslint.config.mjs`) with React rules scoped to `apps/web` and Prettier (`.prettierrc`, `.prettierignore`, `.gitignore`)
- [x] Create `@hisabai/shared` (`packages/shared`) with `HealthResponseSchema`, `ApiErrorSchema`, and `MagicLinkLoginSchema`
- [x] Initialize Supabase CLI project (`supabase/config.jsonc` with `project_id: "hisabai"`, `supabase/README.md`) and baseline migration (`supabase/migrations/20261214000000_init_foundation.sql`) with zero business tables
- [x] Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) with live local Supabase via `supabase/setup-cli@v1`
- [x] Write root `README.md` with setup, local Supabase env mapping, verification commands, and `SUPABASE_SERVICE_ROLE_KEY` security warning
- [x] Create `specs/tasks/01-foundation.md` task checklist and Open Questions

## Milestone M2: API Foundation (`apps/api`)

- [x] Scaffold `apps/api` package, TypeScript config, Vitest config, and `.env.example`
- [x] Implement Zod-validated env loader (`src/config/env.ts`) with fail-fast exit on missing/invalid required variables
- [x] Implement structured JSON logger (`pino`) with secret redaction (`src/lib/logger.ts`)
- [x] Implement PostgreSQL pool & live DB connectivity check (`src/db/pool.ts`)
- [x] Implement middleware stack: `requestId`, `requestLogger`, `helmet`, CORS allowlist, rate limiting, webhook `rawBody` capture, 404 handler, and central `errorHandler`
- [x] Implement `GET /health` returning HTTP `200` with version and live DB connectivity status (and `503` when DB check fails)
- [x] Add `apps/api` unit and live Supabase integration Vitest suites (`env.test.ts`, `app.test.ts`, `health.integration.test.ts`)

## Milestone M3: Web Foundation (`apps/web`)

- [x] Scaffold `apps/web` package with Vite, React, TypeScript, Tailwind CSS v4, Vitest, and `.env.example`
- [x] Implement Zod-validated client env loader (`src/config/env.ts`) without any `service_role` secret references
- [x] Implement React Router routes (`/login`, `/dashboard`, `/` and `*` redirects)
- [x] Implement placeholder magic-link-only `LoginPage` (no password field) and `DashboardPage`
- [x] Add `apps/web` Vitest suites (`LoginPage.test.tsx`, `DashboardPage.test.tsx`, and `buildSecrets.test.ts` verifying no `service_role` secret in `dist/`)

## Integration & Acceptance Verification

- [x] Run `pnpm install` at root and generate `pnpm-lock.yaml`
- [x] Start local Supabase (`pnpm db:start`) and verify `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` pass
- [x] Verify `pnpm dev` starts both `apps/api` and `apps/web` and `GET /health` returns HTTP `200` against live local Supabase

## Open Questions

Items intentionally deferred from SPEC 01 to future specs:

1. **Authentication & Session Management**: Exact Supabase Auth magic-link redirect URLs, OTP vs magic-link UX for low-literacy shopkeepers, and session refresh/JWT verification middleware in `apps/api`.
2. **Multi-Tenant Data Model & RLS**: Tenant (`shops` / `dairies`) schema, `user_roles`, PostgreSQL RLS policies, and `pg` / Supabase client query pattern in `apps/api`.
3. **WhatsApp Integration**: Meta Cloud API vs BSP provider choice, `X-Hub-Signature-256` verification specifics, webhook verification challenge (`GET /webhooks/whatsapp`), and media/voice note handling.
4. **AI & Ledger Extraction**: LLM provider/model selection, Hinglish/Hindi voice transcription pipeline, and confidence/confirmation workflows for khata entries.
5. **Billing & Payments**: Subscription tiers, UPI/Razorpay webhook integration, and usage metering.
