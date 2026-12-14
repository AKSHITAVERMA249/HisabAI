# Backup & Restore Runbook (HisabAI)

## 1. Production Backup Policy (Supabase Postgres)

- **Automated Daily Snapshots + PITR**: Enable Point-in-Time Recovery (PITR) on the production Supabase project so any timestamp down to the minute can be restored in case of accidental corruption.
- **Immutability Guarantee**: `ledger_entries` and `audit_logs` disallow `UPDATE`/`DELETE` at DB trigger level, reducing accidental mutation blast radius.
- **Frequency**: Daily physical backups (Supabase managed) + monthly verified logical restore drill using `scripts/backup-restore-drill.sh`.

## 2. Executing a Restore Verification Drill

Run locally against Docker/Supabase:

```bash
chmod +x scripts/backup-restore-drill.sh
./scripts/backup-restore-drill.sh
```

What the drill verifies:

1. Exports the full `public` schema, tables, RLS policies, functions, triggers, and rows via `pg_dump`.
2. Creates a clean scratch database (`hisabai_restore_drill`).
3. Restores the dump cleanly with `ON_ERROR_STOP=1`.
4. Asserts exact row-count equality across `businesses`, `customers`, `transactions`, `ledger_entries`, `milk_records`, and `subscriptions`.
5. Cleans up the scratch database and temporary SQL dump.

## 3. Production Emergency Restore Checklist

1. Pause incoming writes (put `api` into maintenance or disable webhooks in Meta/Razorpay dashboard if needed during point-in-time recovery).
2. Restore to a **new Supabase branch / target project** or PITR snapshot first — never blindly overwrite live primary without verifying row counts and latest `ledger_entries` timestamp.
3. Verify health and RLS smoke queries (`psql` + read-only `/health`).
4. Update `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` in `apps/api` and frontend hosts if promoted to a new project.
5. Re-enable traffic and watch `GET /api/admin/alerts` and Sentry errors for 15 minutes.
