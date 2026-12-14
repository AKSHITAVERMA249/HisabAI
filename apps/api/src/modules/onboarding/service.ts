import {
  OnboardingCollectedSchema,
  OnboardingInputSchema,
  type OnboardingCollected,
  type OnboardingInput,
  type OnboardingState,
} from '@hisabai/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Logger } from '../../lib/logger.js';
import { writeAuditLog, type DbPoolLike, type DbQueryable } from '../../services/auditLog.js';
import { ensureDefaultTrialSubscription } from '../subscriptions/subscriptionService.js';
import { ONBOARDING_MESSAGES } from './messages.js';
import { SESSION_TTL_MS, transitionOnboarding } from './stateMachine.js';
import type { HandleOnboardingResult, OnboardingSessionSnapshot } from './types.js';

export interface CreateMagicLinkResult {
  url: string;
}

export interface OnboardingServiceDeps {
  pool: DbPoolLike;
  supabaseAdmin: SupabaseClient;
  createMagicLink: (userId: string) => Promise<CreateMagicLinkResult>;
  logger?: Logger;
  now?: () => Date;
  beforeCompletionTx?: () => Promise<void>;
}

interface OnboardingSessionRow {
  id: string;
  phone_e164: string;
  state: OnboardingState;
  collected: unknown;
  expires_at: string;
}

interface ExistingBusinessRow {
  user_id: string;
  business_id: string | null;
  business_name: string | null;
}

export function phoneToInternalEmail(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, '');
  return `wa_${digits}@auth.hisabai.local`;
}

function isNewBusinessCommand(value: string): boolean {
  return value.trim().toLowerCase() === 'naya business';
}

async function findAuthUserIdByPhone(
  executor: DbQueryable,
  phoneE164: string,
): Promise<string | null> {
  const digits = phoneE164.replace(/\D/g, '');
  const internalEmail = phoneToInternalEmail(phoneE164);

  const profileRes = await executor.query<{ id: string }>(
    `SELECT id FROM public.users_profile WHERE phone_e164 = $1 LIMIT 1`,
    [phoneE164],
  );
  if (profileRes.rows[0]?.id) {
    return profileRes.rows[0].id;
  }

  const authRes = await executor.query<{ id: string }>(
    `SELECT id
     FROM auth.users
     WHERE phone = $1
        OR phone = $2
        OR email = $3
     LIMIT 1`,
    [phoneE164, digits, internalEmail],
  );
  return authRes.rows[0]?.id ?? null;
}

async function ensureAuthUser(
  pool: DbPoolLike,
  supabaseAdmin: SupabaseClient,
  phoneE164: string,
): Promise<string> {
  const existingId = await findAuthUserIdByPhone(pool, phoneE164);
  if (existingId) {
    return existingId;
  }

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    phone: phoneE164,
    phone_confirm: true,
    email: phoneToInternalEmail(phoneE164),
    email_confirm: true,
  });

  if (!error && data.user) {
    return data.user.id;
  }

  // Handle concurrent create race by checking auth.users again
  const retryLookup = await findAuthUserIdByPhone(pool, phoneE164);
  if (retryLookup) {
    return retryLookup;
  }

  throw new Error(`Unable to ensure auth user: ${error?.message ?? 'unknown error'}`);
}

async function upsertOnboardingSession(
  executor: DbQueryable,
  phoneE164: string,
  state: OnboardingState,
  collected: OnboardingCollected,
  expiresAt: Date,
  now: Date,
): Promise<void> {
  await executor.query(
    `INSERT INTO public.onboarding_sessions (
       phone_e164,
       state,
       collected,
       created_at,
       updated_at,
       expires_at
     )
     VALUES ($1, $2, $3::jsonb, $4, $4, $5)
     ON CONFLICT (phone_e164) DO UPDATE
     SET
       state = EXCLUDED.state,
       collected = EXCLUDED.collected,
       updated_at = EXCLUDED.updated_at,
       expires_at = EXCLUDED.expires_at`,
    [phoneE164, state, JSON.stringify(collected), now.toISOString(), expiresAt.toISOString()],
  );
}

export function createOnboardingService(deps: OnboardingServiceDeps) {
  const { pool, supabaseAdmin, createMagicLink, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  return {
    async handleOnboardingMessage(rawInput: OnboardingInput): Promise<HandleOnboardingResult> {
      const input = OnboardingInputSchema.parse(rawInput);
      const now = nowFn();
      const trimmedValue = input.value.trim();

      const [sessionRes, existingRes] = await Promise.all([
        pool.query<OnboardingSessionRow>(
          `SELECT
             id,
             phone_e164,
             state,
             collected,
             expires_at::text AS expires_at
           FROM public.onboarding_sessions
           WHERE phone_e164 = $1
           LIMIT 1`,
          [input.phone_e164],
        ),
        pool.query<ExistingBusinessRow>(
          `SELECT
             u.id AS user_id,
             b.id AS business_id,
             b.name AS business_name
           FROM public.users_profile u
           LEFT JOIN public.business_members bm
             ON bm.user_id = u.id
            AND bm.status = 'active'
           LEFT JOIN public.businesses b
             ON b.id = bm.business_id
           WHERE u.phone_e164 = $1
           ORDER BY b.created_at ASC NULLS LAST, b.id ASC NULLS LAST`,
          [input.phone_e164],
        ),
      ]);

      const rawSession = sessionRes.rows[0];
      const parsedCollected = rawSession
        ? OnboardingCollectedSchema.parse(rawSession.collected ?? {})
        : {};
      const sessionSnapshot: OnboardingSessionSnapshot | null = rawSession
        ? {
            state: rawSession.state,
            collected: parsedCollected,
            expiresAt: new Date(rawSession.expires_at),
          }
        : null;

      const existingUserId = existingRes.rows[0]?.user_id;
      const existingBusinesses = existingRes.rows
        .filter((row): row is { user_id: string; business_id: string; business_name: string } =>
          Boolean(row.business_id && row.business_name),
        )
        .map((row) => ({ id: row.business_id, name: row.business_name }));

      const inAdditionalBusinessFlow =
        Boolean(existingUserId) &&
        sessionSnapshot !== null &&
        sessionSnapshot.collected.is_additional_business === true &&
        sessionSnapshot.state !== 'COMPLETED' &&
        (sessionSnapshot.expiresAt === null || sessionSnapshot.expiresAt.getTime() > now.getTime());

      if (existingUserId && !inAdditionalBusinessFlow) {
        if (isNewBusinessCommand(trimmedValue)) {
          const nextCollected: OnboardingCollected = { is_additional_business: true };
          const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
          await upsertOnboardingSession(
            pool,
            input.phone_e164,
            'ASK_SHOP_NAME',
            nextCollected,
            expiresAt,
            now,
          );
          return {
            reply: {
              type: 'text',
              body: ONBOARDING_MESSAGES.newBusinessAskShopName,
            },
            state: 'ASK_SHOP_NAME',
            userId: existingUserId,
          };
        }

        if (existingBusinesses.length === 1 && existingBusinesses[0]) {
          const { url } = await createMagicLink(existingUserId);
          return {
            reply: {
              type: 'text',
              body: ONBOARDING_MESSAGES.existingSingleBusiness(existingBusinesses[0].name, url),
            },
            state: 'COMPLETED',
            userId: existingUserId,
            businessId: existingBusinesses[0].id,
            magicLinkUrl: url,
            existingBusinesses,
          };
        }

        if (existingBusinesses.length >= 2) {
          return {
            reply: {
              type: 'text',
              body: ONBOARDING_MESSAGES.existingMultipleBusinesses(
                existingBusinesses.map((b) => b.name),
              ),
            },
            state: 'COMPLETED',
            userId: existingUserId,
            existingBusinesses,
          };
        }
      }

      const transition = transitionOnboarding(sessionSnapshot, input, now);
      const completeEffect = transition.effects.find((e) => e.type === 'complete_onboarding');

      if (!completeEffect) {
        const persistEffect = transition.effects.find((e) => e.type === 'persist_session');
        if (persistEffect && persistEffect.type === 'persist_session') {
          await upsertOnboardingSession(
            pool,
            input.phone_e164,
            persistEffect.state,
            persistEffect.collected,
            persistEffect.expiresAt,
            now,
          );
        }

        return {
          reply: transition.reply,
          state: transition.nextState,
        };
      }

      // Completion flow (2-step idempotent: auth user first, then atomic Postgres transaction)
      const collected = completeEffect.collected;
      const shopName = collected.shop_name?.trim();
      const businessType = collected.business_type;
      if (!shopName || !businessType) {
        return {
          reply: { type: 'text', body: ONBOARDING_MESSAGES.completionError },
          state: 'ASK_SHOP_NAME',
        };
      }

      let userId: string;
      let businessId: string;

      try {
        // Step 1: Ensure Supabase Auth user (outside Postgres transaction)
        userId = await ensureAuthUser(pool, supabaseAdmin, input.phone_e164);

        if (deps.beforeCompletionTx) {
          await deps.beforeCompletionTx();
        }

        // Step 2: Single Postgres transaction for profile + business + owner membership + audit + session COMPLETED
        const client = await pool.connect();
        try {
          await client.query('BEGIN');

          // Ensure session row exists and lock it to prevent duplicate business creation on concurrent retry
          await upsertOnboardingSession(
            client,
            input.phone_e164,
            'ASK_FIRST_ENTRY',
            collected,
            new Date(now.getTime() + SESSION_TTL_MS),
            now,
          );

          const lockedSession = await client.query<{
            state: OnboardingState;
            collected: unknown;
          }>(
            `SELECT state, collected
             FROM public.onboarding_sessions
             WHERE phone_e164 = $1
             FOR UPDATE`,
            [input.phone_e164],
          );

          const lockedCollected = OnboardingCollectedSchema.parse(
            lockedSession.rows[0]?.collected ?? {},
          );

          await client.query(
            `INSERT INTO public.users_profile (id, phone_e164, name, language)
             VALUES ($1, $2, NULL, 'hinglish')
             ON CONFLICT (id) DO NOTHING`,
            [userId, input.phone_e164],
          );

          if (lockedSession.rows[0]?.state === 'COMPLETED' && lockedCollected.business_id) {
            businessId = lockedCollected.business_id;
          } else {
            const bizInsert = await client.query<{ id: string }>(
              `INSERT INTO public.businesses (name, business_type, status)
               VALUES ($1, $2, 'trial')
               RETURNING id`,
              [shopName, businessType],
            );

            const insertedBizId = bizInsert.rows[0]?.id;
            if (!insertedBizId) {
              throw new Error('Failed to create business');
            }
            businessId = insertedBizId;

            await client.query(
              `INSERT INTO public.business_members (business_id, user_id, role, status)
               VALUES ($1, $2, 'owner', 'active')
               ON CONFLICT (business_id, user_id) DO NOTHING`,
              [businessId, userId],
            );

            await ensureDefaultTrialSubscription(client, businessId, now);

            await writeAuditLog(client, {
              businessId,
              actorId: userId,
              action: 'business.created',
              resourceType: 'business',
              resourceId: businessId,
              metadata: {
                business_type: businessType,
                has_first_entry_text: Boolean(collected.first_entry_text),
              },
            });

            const completedCollected: OnboardingCollected = {
              ...collected,
              business_id: businessId,
            };

            await upsertOnboardingSession(
              client,
              input.phone_e164,
              'COMPLETED',
              completedCollected,
              new Date(now.getTime() + SESSION_TTL_MS),
              now,
            );
          }

          await client.query('COMMIT');
        } catch (txError) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // ignore rollback error
          }
          throw txError;
        } finally {
          client.release();
        }
      } catch (err) {
        logger?.error({ err }, 'Onboarding completion failed');
        return {
          reply: {
            type: 'text',
            body: ONBOARDING_MESSAGES.completionError,
          },
          state: 'ASK_FIRST_ENTRY',
        };
      }

      const { url } = await createMagicLink(userId);
      return {
        reply: {
          type: 'text',
          body: ONBOARDING_MESSAGES.completion(shopName, url),
        },
        state: 'COMPLETED',
        magicLinkUrl: url,
        businessId,
        userId,
      };
    },
  };
}
