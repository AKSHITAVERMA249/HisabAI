# SPEC 04: WhatsApp Cloud API Integration — Task Checklist

## Milestone 1: Task Checklist & Database Migration (`supabase/migrations/`)

- [x] Create `specs/tasks/04-whatsapp-integration.md` with checkboxes and Open Questions
- [x] Add `supabase/migrations/20261214000004_whatsapp_integration.sql` (`whatsapp_processing_status` enum, `whatsapp_messages`, `conversation_state`, RLS enabled, zero client policies)
- [x] Apply migration cleanly via `pnpm db:reset`

## Milestone 2: Shared Schemas, API Env, CI & Logger Redaction

- [x] Add `packages/shared/src/whatsapp.ts` (Meta webhook payload Zod schemas, hub verification schema, message type enum) and export from `packages/shared/src/index.ts`
- [x] Add `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `WHATSAPP_API_BASE_URL` to `apps/api/src/config/env.ts`, `.env.example`, `.github/workflows/ci.yml`, local `.env`, and existing test fixtures
- [x] Add WhatsApp secret & phone redaction paths in `apps/api/src/lib/logger.ts`

## Milestone 3: Signature, Outbound Client, Formatter & Command Router (`apps/api/src/modules/whatsapp/`)

- [x] Create `apps/api/src/modules/whatsapp/signature.ts` (`verifyMetaSignature` with `X-Hub-Signature-256` against raw body)
- [x] Create `apps/api/src/modules/whatsapp/whatsappClient.ts` (`sendText`, `sendButtons` max 3, `sendList`, `sendTemplate`, backoff retry on `5xx`/`429`, failure logging)
- [x] Create `apps/api/src/modules/whatsapp/formatter.ts` (Indian `₹1,500` formatting and Hinglish templates)
- [x] Create `apps/api/src/modules/whatsapp/commandRouter.ts` (deterministic parser for `"hisab"`, `"balance <naam>"`, `"udhaar <naam> <amount>"`, `"jama <naam> <amount>"`, `"aaj ka hisab"`, `"menu"`, `"business badlo"`)

## Milestone 4: Inbound Processor, Webhooks, Wiring & Simulator

- [x] Create `apps/api/src/modules/whatsapp/inboundProcessor.ts` (idempotent `message_id` insert, text/interactive/audio/status handling, unknown -> onboarding, 1 vs 2+ business selection in `conversation_state`, 5-min `[Haan]`/`[Nahi]` confirmation, reply only after DB commit)
- [x] Create `apps/api/src/routes/webhooks.ts` (`GET /api/webhooks/whatsapp` challenge, `POST /api/webhooks/whatsapp` raw-body signature check + 401/200 + async processing) and wire into `apps/api/src/app.ts`
- [x] Create `scripts/wa-simulate.ts` and root `wa:simulate` script in `package.json`

## Milestone 5: Tests & Verification

- [x] Add unit tests (`apps/api/src/__tests__/whatsappUnit.test.ts`) for signature verification, INR formatting, command parsing, and outbound client retry/buttons
- [x] Add integration tests (`apps/api/src/__tests__/whatsapp.integration.test.ts`) for invalid/valid signature, 3x duplicate webhook idempotency, unknown vs known sender, 2-business selection persistence, 5-min expiry on `"Haan"`, DB failure safety, audio & status callbacks
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` for `whatsapp_messages` and `conversation_state`
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, `pnpm test`, and verify `scripts/wa-simulate.ts`

## Open Questions

1. **Unmatched customer on WhatsApp**: Replies in Hinglish that the customer was not found (no implicit creation outside explicit flows).
2. **WhatsApp env vars**: Required in `apps/api/src/config/env.ts` (fail-fast per Rule 8/SPEC 01) with CI test values in `.github/workflows/ci.yml` and `.env.example`.
3. **Command roles**: `"udhaar"` (`CREDIT`) and `"jama"` (`PAYMENT`) allow active `'owner'`, `'manager'`, and `'staff'` members; `ADJUSTMENT` and `REVERSAL` are not in the temporary Spec 04 command router.
