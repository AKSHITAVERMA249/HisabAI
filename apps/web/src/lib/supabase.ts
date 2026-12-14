import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { webEnv } from '../config/env';

let cachedClient: SupabaseClient | null = null;

export function getWebSupabaseClient(): SupabaseClient | null {
  if (!webEnv.VITE_SUPABASE_ANON_KEY) {
    return null;
  }

  if (!cachedClient) {
    cachedClient = createClient(webEnv.VITE_SUPABASE_URL, webEnv.VITE_SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedClient;
}
