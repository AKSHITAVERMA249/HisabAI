import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ApiEnv } from '../config/env.js';

export type JwtAssuranceLevel = 'aal1' | 'aal2';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  phone: string | null;
  aal?: JwtAssuranceLevel | null;
}

export type VerifyAuthTokenFn = (token: string) => Promise<AuthenticatedUser | null>;

/**
 * Reads `aal` from a token only AFTER Supabase Auth has cryptographically verified it.
 */
function extractVerifiedJwtAal(token: string): JwtAssuranceLevel | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) {
      return null;
    }
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const json = Buffer.from(`${normalized}${pad}`, 'base64').toString('utf8');
    const payload = JSON.parse(json) as { aal?: unknown };
    return payload.aal === 'aal1' || payload.aal === 'aal2' ? payload.aal : null;
  } catch {
    return null;
  }
}

export function createSupabaseAdminClient(
  env: Pick<ApiEnv, 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'>,
): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

export function createSupabaseTokenVerifier(supabaseAdmin: SupabaseClient): VerifyAuthTokenFn {
  return async (token: string): Promise<AuthenticatedUser | null> => {
    try {
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (error || !data.user) {
        return null;
      }

      return {
        id: data.user.id,
        email: data.user.email ?? null,
        phone: data.user.phone ?? null,
        aal: extractVerifiedJwtAal(token),
      };
    } catch {
      return null;
    }
  };
}
