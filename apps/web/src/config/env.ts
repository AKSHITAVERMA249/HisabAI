import { z } from 'zod';

const WebEnvSchema = z.object({
  VITE_SUPABASE_URL: z.string().url().default('http://127.0.0.1:54321'),
  VITE_SUPABASE_ANON_KEY: z.string().default(''),
  VITE_API_BASE_URL: z.string().url().default('http://localhost:3001'),
});

export type WebEnv = z.infer<typeof WebEnvSchema>;

export function parseWebEnv(raw: Record<string, unknown>): WebEnv {
  return WebEnvSchema.parse({
    VITE_SUPABASE_URL: raw.VITE_SUPABASE_URL || undefined,
    VITE_SUPABASE_ANON_KEY: raw.VITE_SUPABASE_ANON_KEY ?? undefined,
    VITE_API_BASE_URL: raw.VITE_API_BASE_URL || undefined,
  });
}

export const webEnv: WebEnv = parseWebEnv(import.meta.env);
