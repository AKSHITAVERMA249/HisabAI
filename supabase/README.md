# HisabAI Supabase Configuration

This directory contains the local Supabase CLI configuration (`config.jsonc`) and PostgreSQL migration scaffolding (`migrations/`) for HisabAI.

## Scope (SPEC 01: Foundation)

- `migrations/20261214000000_init_foundation.sql` is a baseline scaffolding migration with no business tables.
- Domain schemas, multi-tenant tables, and Row-Level Security (RLS) policies will be added in future specs.

## Common Commands

Run from the repository root:

```bash
pnpm db:start   # Start local Supabase stack (Postgres, Auth, Studio, etc.)
pnpm db:status  # Inspect running services and connection keys
pnpm db:reset   # Re-apply migrations cleanly
pnpm db:stop    # Stop local Supabase stack
```

To print local environment variables for `.env` setup:

```bash
pnpm exec supabase status -o env
```

Do not commit `supabase/.temp/`, `supabase/.branches/`, or any `.env` files containing secrets.
