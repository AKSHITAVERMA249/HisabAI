import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ApiEnv } from '../config/env.js';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  phone: string | null;
}

export type VerifyAuthTokenFn = (token: string) => Promise<AuthenticatedUser | null>;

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
      };
    } catch {
      return null;
    }
  };
}
