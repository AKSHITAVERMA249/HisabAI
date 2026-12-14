# HisabAI Environment Variable Guide

Never commit `.env` or `.env.local` files to Git. Server-only secrets live **only** in `apps/api` (never in `apps/web`, `apps/admin`, or n8n logs).

## 1. Backend API (`apps/api/.env`)

| Variable                          | Required | Default / Example                             | Secret  | Purpose                                           |
| --------------------------------- | -------- | --------------------------------------------- | ------- | ------------------------------------------------- |
| `NODE_ENV`                        | No       | `development` / `production`                  | No      | Runtime mode                                      |
| `PORT`                            | No       | `3001`                                        | No      | Express listen port                               |
| `APP_VERSION`                     | No       | `0.1.0`                                       | No      | Returned by `/health` & Sentry release            |
| `LOG_LEVEL`                       | No       | `info`                                        | No      | Pino log level (`silent` in tests)                |
| `CORS_ALLOWED_ORIGINS`            | No       | `http://localhost:5173,http://localhost:5175` | No      | Comma-separated exact HTTP/HTTPS origins          |
| `RATE_LIMIT_WINDOW_MS`            | No       | `60000`                                       | No      | Global API rate-limit window (ms)                 |
| `RATE_LIMIT_MAX_REQUESTS`         | No       | `100`                                         | No      | Max API requests per window                       |
| `WEBHOOK_RATE_LIMIT_WINDOW_MS`    | No       | `60000`                                       | No      | `/api/webhooks/*` rate-limit window (ms)          |
| `WEBHOOK_RATE_LIMIT_MAX_REQUESTS` | No       | `300`                                         | No      | Max webhook bursts per window                     |
| `API_PUBLIC_URL`                  | No       | `https://api.hisabai.com`                     | No      | Base URL used for magic links & payment links     |
| `WEB_APP_URL`                     | No       | `https://app.hisabai.com`                     | No      | Web dashboard origin for magic-link redirect      |
| `DATABASE_URL`                    | **Yes**  | `postgresql://...`                            | **Yes** | Direct Postgres connection for API pool           |
| `SUPABASE_URL`                    | **Yes**  | `https://<ref>.supabase.co`                   | No      | Supabase project API URL                          |
| `SUPABASE_ANON_KEY`               | **Yes**  | `eyJ...`                                      | No      | Supabase public anon key                          |
| `SUPABASE_SERVICE_ROLE_KEY`       | **Yes**  | `eyJ...`                                      | **Yes** | Admin RLS-bypassing key (`apps/api` ONLY)         |
| `WHATSAPP_VERIFY_TOKEN`           | **Yes**  | random string                                 | **Yes** | Meta webhook GET challenge verify token           |
| `WHATSAPP_APP_SECRET`             | **Yes**  | Meta app secret                               | **Yes** | Verifies `X-Hub-Signature-256` on raw body        |
| `WHATSAPP_ACCESS_TOKEN`           | **Yes**  | Meta permanent token                          | **Yes** | Sends outbound WhatsApp messages & media download |
| `WHATSAPP_PHONE_NUMBER_ID`        | **Yes**  | `123456789012345`                             | No      | Meta WABA sender phone ID                         |
| `GEMINI_API_KEY`                  | **Yes**  | Google AI key                                 | **Yes** | Intent extraction & voice transcription           |
| `GEMINI_MODEL`                    | No       | `gemini-2.5-flash`                            | No      | Swappable Gemini model ID                         |
| `PAYMENT_PROVIDER`                | No       | `mock`                                        | No      | Payment provider adapter identifier               |
| `PAYMENT_WEBHOOK_SECRET`          | No       | random >=32 chars                             | **Yes** | HMAC webhook secret for payment webhooks          |
| `INTERNAL_REMINDERS_TOKEN`        | No       | random >=32 chars                             | **Yes** | Narrowly-scoped bearer token for n8n triggers     |
| `BILLING_PROVIDER`                | No       | `stub`                                        | No      | Subscription billing provider adapter             |
| `SENTRY_DSN`                      | No       | `https://<key>@o0.ingest.sentry.io/<id>`      | No      | Optional Sentry DSN for 5xx envelope capture      |
| `SENTRY_ENVIRONMENT`              | No       | `staging` / `production`                      | No      | Sentry environment tag                            |

## 2. Business Dashboard (`apps/web/.env`) & Admin App (`apps/admin/.env`)

Only public client variables (`VITE_*`) are allowed:

- `VITE_SUPABASE_URL` — Supabase API URL
- `VITE_SUPABASE_ANON_KEY` — Supabase public anon key
- `VITE_API_BASE_URL` — API origin (`https://api.hisabai.com`)

> CI (`pnpm security:check`) and Vitest (`buildSecrets.test.ts`) fail the build if `service_role`, `WHATSAPP_APP_SECRET`, `PAYMENT_WEBHOOK_SECRET`, or `INTERNAL_REMINDERS_TOKEN` ever appear in `apps/web` or `apps/admin`.
