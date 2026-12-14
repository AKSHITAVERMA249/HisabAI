# SPEC 05: Gemini Intent Extraction — Task Checklist

## Milestone 1: Task Checklist & Database Migration (`supabase/migrations/`)

- [x] Create `specs/tasks/05-gemini-intent-extraction.md` with checkboxes and Open Questions
- [x] Add `supabase/migrations/20261214000005_ai_processing_logs.sql` (`ai_processing_logs` table, `(business_id, created_at)` index, RLS for `owner`/`manager` SELECT only)
- [x] Apply migration cleanly via `pnpm db:reset`

## Milestone 2: Shared AI Intent Union, Env, CI & Logger Redaction

- [x] Add `packages/shared/src/ai.ts` (`IntentResultSchema` Zod discriminated union for all 10 intents) and export from `packages/shared/src/index.ts`
- [x] Add `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_API_BASE_URL`, `AI_CONFIDENCE_THRESHOLD`, and `LARGE_AMOUNT_CONFIRM_THRESHOLD_INR` to `apps/api/src/config/env.ts`, `.env.example`, `.github/workflows/ci.yml`, local `.env`, and existing test fixtures
- [x] Update `apps/api/src/lib/logger.ts` to redact `GEMINI_API_KEY`, `transcript`, and `prompt`

## Milestone 3: AIProvider, Versioned Prompt & GeminiProvider (`apps/api/src/modules/ai/`)

- [x] Create `apps/api/src/modules/ai/types.ts` (`AIProvider` interface: `extractIntent`, `transcribe`)
- [x] Create versioned system prompt `apps/api/src/modules/ai/prompts/intent-v1.ts`
- [x] Create `apps/api/src/modules/ai/hindiNumbers.ts` (Devanagari digits & Hindi/Hinglish number words)
- [x] Create `apps/api/src/modules/ai/aiLogService.ts` (`ai_processing_logs` persistence without full PII prompts)
- [x] Create `apps/api/src/modules/ai/geminiProvider.ts` (structured JSON output, Zod validation + 1 retry + fallback, token logging, `transcribe` audio via Gemini)

## Milestone 4: Media Download & Backend Pipeline (`apps/api/src/modules/whatsapp/`)

- [x] Create `apps/api/src/modules/whatsapp/mediaClient.ts` (Meta media URL lookup + authenticated download)
- [x] Update `apps/api/src/modules/whatsapp/formatter.ts` with voice transcript preview, low-confidence clarification, customer-create offer, history, reminder note, and outage fallback
- [x] Update `apps/api/src/modules/whatsapp/inboundProcessor.ts` and `apps/api/src/app.ts` to replace deterministic command routing with the AI + voice + backend confirmation pipeline (`idempotency_key` derived from `message_id`)

## Milestone 5: Tests & Verification

- [x] Add `apps/api/src/__tests__/aiUnit.test.ts` (GeminiProvider validation/retry/fallback/transcribe, Hindi number normalization)
- [x] Add `apps/api/src/__tests__/aiGolden.test.ts` (60+ Hinglish/Hindi golden utterances with per-intent accuracy report)
- [x] Add `apps/api/src/__tests__/aiPipeline.integration.test.ts` (Hinglish write + `[Haan]`/`[Nahi]`, voice download + transcript confirmation, ambiguous/missing-customer flows, prompt-injection tests, Gemini outage safety, `ai_processing_logs` token tracking)
- [x] Extend `apps/api/src/__tests__/rls.integration.test.ts` for `ai_processing_logs` (`owner`/`manager` read, `staff`/cross-tenant/`anon` denied)
- [x] Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and `pnpm test` against live local Supabase

## Open Questions

1. **`add_customer` & `update_customer` confirmation**: Routed through `[Haan]` / `[Nahi]` `pending_action` confirmation before writing to `customers`.
2. **`send_reminder` intent**: Parsed in the 10-intent Zod discriminated union and replies in Hinglish that reminder sending will be enabled in a later milestone (out of scope for Spec 05).
3. **`GEMINI_API_KEY` in CI**: Required in `apps/api/src/config/env.ts`; CI runs `GeminiProvider` and the 60+ golden set deterministically offline using mocked HTTP responses.
