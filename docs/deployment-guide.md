# HisabAI Staging & Production Deployment Guide

HisabAI separates **staging** and **production** across every tier so migrations, load tests, and webhook integrations can be verified safely before promoting to production.

## Architecture Topology

| Component                      | Host                         | Staging Target                                                                          | Production Target                              |
| ------------------------------ | ---------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **API (`apps/api`)**           | Render / Railway (Docker)    | `hisabai-api-staging` (`render.yaml`)                                                   | `hisabai-api-prod` (`render.yaml`)             |
| **Business Web (`apps/web`)**  | Vercel                       | Preview / Staging project (`apps/web/vercel.json`)                                      | `app.hisabai.com` (`apps/web/vercel.json`)     |
| **Super Admin (`apps/admin`)** | Vercel                       | `admin-staging.hisabai.com` (`apps/admin/vercel.json`)                                  | `admin.hisabai.com` (`apps/admin/vercel.json`) |
| **Database & Auth**            | Supabase Cloud               | `hisabai-staging` project (PITR enabled)                                                | `hisabai-prod` project (Daily Backup + PITR)   |
| **Schedulers**                 | Hosted n8n                   | Staging workflows (`auto-reminders-schedule.json`, `subscription-expiry-schedule.json`) | Production workflows                           |
| **Errors / Alerts**            | Sentry + `/api/admin/alerts` | `SENTRY_ENVIRONMENT=staging`                                                            | `SENTRY_ENVIRONMENT=production`                |

## Deployment Steps

### 1. Supabase (Staging -> Production)

1. Create separate Supabase projects for `staging` and `production`.
2. Push migrations sequentially:
   ```bash
   supabase link --project-ref <project-ref>
   supabase db push
   ```
3. Enable TOTP MFA in Supabase Auth so `apps/admin` super admins can complete `aal2`.
4. Enable daily backups and PITR on `production` (see `docs/backup-restore-runbook.md`).

### 2. Backend API (Render / Railway)

1. Deploy using `apps/api/Dockerfile` and `render.yaml` (`healthCheckPath: /health`).
2. Populate all required secrets in Render/Railway environment groups (`DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WHATSAPP_*`, `GEMINI_API_KEY`, `PAYMENT_WEBHOOK_SECRET`, `INTERNAL_REMINDERS_TOKEN`, `SENTRY_DSN`).
3. Verify `GET https://<api-host>/health` returns `200` with `"db": { "connected": true }`.

### 3. Frontends (Vercel)

1. Connect `apps/web` and `apps/admin` as separate Vercel projects pointing to their respective Root Directories (`apps/web` and `apps/admin`), using the checked-in `vercel.json` build/rewrite rules.
2. Configure ONLY `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_API_BASE_URL` on Vercel.
3. Add both Vercel origins to `CORS_ALLOWED_ORIGINS` on `apps/api`.

### 4. Hosted n8n Workflows (Scheduling Only)

1. Import `n8n/workflows/auto-reminders-schedule.json` and `n8n/workflows/subscription-expiry-schedule.json`.
2. Set `HISABAI_API_URL` and `INTERNAL_REMINDERS_TOKEN` in n8n environment variables. Never store Postgres or Supabase credentials in n8n.
