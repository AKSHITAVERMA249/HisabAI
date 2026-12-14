import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ApiEnv } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import type { DbPoolLike } from '../services/auditLog.js';

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;

export interface MagicLinkSessionTokens {
  accessToken: string;
  refreshToken: string;
}

export type ExchangeUserForSessionFn = (userId: string) => Promise<MagicLinkSessionTokens>;

export interface MagicLinkServiceDeps {
  env: Pick<ApiEnv, 'API_PUBLIC_URL' | 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>;
  pool: DbPoolLike;
  supabaseAdmin: SupabaseClient;
  logger?: Logger;
  now?: () => Date;
  exchangeUserForSession?: ExchangeUserForSessionFn;
}

export function hashMagicToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function createDefaultSessionExchanger(
  env: Pick<ApiEnv, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>,
  supabaseAdmin: SupabaseClient,
): ExchangeUserForSessionFn {
  const anonAuthClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  return async (userId: string): Promise<MagicLinkSessionTokens> => {
    const { data: userData, error: getUserError } =
      await supabaseAdmin.auth.admin.getUserById(userId);
    if (getUserError || !userData.user) {
      throw new Error('Unable to load auth user for magic-link session');
    }

    let email = userData.user.email;
    if (!email) {
      const digits = (userData.user.phone ?? userId).replace(/\D/g, '') || userId;
      email = `wa_${digits}@auth.hisabai.local`;
      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        email,
        email_confirm: true,
      });
      if (updateError) {
        throw new Error(
          `Unable to prepare auth user for magic-link session: ${updateError.message}`,
        );
      }
    }

    const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });
    const hashedToken = linkData.properties?.hashed_token;
    if (linkError || !hashedToken) {
      throw new Error(
        `Unable to generate magic-link session: ${linkError?.message ?? 'missing token'}`,
      );
    }

    const { data: verified, error: verifyError } = await anonAuthClient.auth.verifyOtp({
      token_hash: hashedToken,
      type: 'magiclink',
    });
    if (verifyError || !verified.session) {
      throw new Error(
        `Unable to verify magic-link session: ${verifyError?.message ?? 'no session'}`,
      );
    }

    return {
      accessToken: verified.session.access_token,
      refreshToken: verified.session.refresh_token,
    };
  };
}

export function createMagicLinkService(deps: MagicLinkServiceDeps) {
  const { env, pool, supabaseAdmin, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());
  const exchangeSession =
    deps.exchangeUserForSession ?? createDefaultSessionExchanger(env, supabaseAdmin);

  return {
    async createMagicLink(userId: string): Promise<{ url: string; expiresAt: Date }> {
      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = hashMagicToken(rawToken);
      const createdAt = nowFn();
      const expiresAt = new Date(createdAt.getTime() + MAGIC_LINK_TTL_MS);

      await pool.query(
        `INSERT INTO public.magic_link_tokens (user_id, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, $4)`,
        [userId, tokenHash, expiresAt.toISOString(), createdAt.toISOString()],
      );

      return {
        url: `${env.API_PUBLIC_URL}/api/auth/magic-link/${rawToken}`,
        expiresAt,
      };
    },

    async consumeMagicLink(
      rawToken: string,
    ): Promise<{ ok: true; userId: string; session: MagicLinkSessionTokens } | { ok: false }> {
      const trimmed = rawToken.trim();
      if (!trimmed || trimmed.length > 256) {
        return { ok: false };
      }

      const tokenHash = hashMagicToken(trimmed);
      const now = nowFn();
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const updated = await client.query<{ user_id: string }>(
          `UPDATE public.magic_link_tokens
           SET used_at = $2
           WHERE token_hash = $1
             AND used_at IS NULL
             AND expires_at > $2
           RETURNING user_id`,
          [tokenHash, now.toISOString()],
        );

        const row = updated.rows[0];
        if (!row) {
          await client.query('ROLLBACK');
          return { ok: false };
        }

        const profileCheck = await client.query<{ disabled_at: string | null }>(
          `SELECT disabled_at::text AS disabled_at
           FROM public.users_profile
           WHERE id = $1
           LIMIT 1`,
          [row.user_id],
        );
        if (profileCheck.rows[0]?.disabled_at) {
          await client.query('ROLLBACK');
          return { ok: false };
        }

        const session = await exchangeSession(row.user_id);
        await client.query('COMMIT');

        return {
          ok: true,
          userId: row.user_id,
          session,
        };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        logger?.error({ err }, 'Failed to consume magic link');
        return { ok: false };
      } finally {
        client.release();
      }
    },
  };
}
