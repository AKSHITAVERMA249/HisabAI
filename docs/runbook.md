# HisabAI Operations Runbook

## 1. Health & Uptime Checks

- **Uptime Endpoint**: `GET /health`
  - Returns `200 OK` when Express & PostgreSQL pool connectivity pass.
  - Returns `503 Service Unavailable` if Postgres cannot respond to `SELECT 1`.
  - Recommended external uptime monitor interval: every 60s against `https://api.hisabai.com/health` and `https://app.hisabai.com`.

## 2. Observability & Operational Alerts

- **Structured Logs**: Pino JSON logs include `requestId` (`X-Request-Id`), HTTP status, and duration. All tokens, passwords, phone numbers, transcripts, and secrets are automatically redacted via `LOG_REDACT_PATHS`.
- **Error Monitoring (Sentry)**: Set `SENTRY_DSN` and `SENTRY_ENVIRONMENT` in `apps/api`. Unhandled 5xx errors emit Sentry v7 envelopes asynchronously without blocking responses.
- **Failure Alerts**: Super admins (with verified MFA `aal2`) query `GET /api/admin/alerts?window_hours=24` for live counts of:
  - Failed or signature-invalid payment webhooks (`provider_webhook_events`)
  - Failed AI intent/transcription calls (`ai_processing_logs`)
  - Failed WhatsApp inbound message runs (`whatsapp_messages`)
  - Failed reminder deliveries (`reminder_logs`)

## 3. Incident Playbooks

### A. WhatsApp Webhooks Returning 401

1. Verify `WHATSAPP_APP_SECRET` in `apps/api` matches Meta App Dashboard.
2. Confirm no reverse proxy alters the raw request body before Node receives it (`req.rawBody` is captured before JSON parsing).

### B. Payment Webhook Mismatch / Flagged Events

1. Inspect `provider_webhook_events` (`processing_status = 'flagged'`) and `audit_logs` (`action = 'payment.webhook_flagged'`).
2. Verify `merchant_payment_accounts.provider_account_id` matches the business and check whether `amount` exceeded the `payment_request`.
3. Never manually `UPDATE` or `DELETE` rows in `ledger_entries`; post reversals or new payments only via API/service layer.

### C. High Latency / Rate Limit (429) on Webhooks

1. Check `WEBHOOK_RATE_LIMIT_MAX_REQUESTS` (default `300`/min) and `RATE_LIMIT_MAX_REQUESTS` (`100`/min).
2. Run `loadtests/webhook-and-ledger.js` against staging to verify `p(95) < 500ms`.

### D. Subscription Expiry & Billing Issues

1. Check `GET /api/subscriptions/current` for status and `usage_counters`.
2. Expired accounts stay readable (`GET /api/ledger/:customerId`, balance queries) while writes return `403` and Hinglish renewal prompts.
3. Verify n8n workflow `n8n/workflows/subscription-expiry-schedule.json` uses the same `INTERNAL_REMINDERS_TOKEN` configured in `apps/api`.
