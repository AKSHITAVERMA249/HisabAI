import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { adminEnv } from '../config/env';

let cachedClient: SupabaseClient | null = null;

export function getAdminSupabaseClient(): SupabaseClient | null {
  if (!adminEnv.VITE_SUPABASE_ANON_KEY) {
    return null;
  }

  if (!cachedClient) {
    cachedClient = createClient(adminEnv.VITE_SUPABASE_URL, adminEnv.VITE_SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedClient;
}
