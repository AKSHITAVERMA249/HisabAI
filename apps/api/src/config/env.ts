import dotenv from 'dotenv';
import { ZodError, z } from 'zod';

const corsAllowedOriginsSchema = z
  .string()
  .min(1)
  .default('http://localhost:5173')
  .transform((value, ctx) => {
    const origins = value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    if (origins.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Must contain at least one valid HTTP or HTTPS origin',
      });
      return z.NEVER;
    }

    for (const origin of origins) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(origin);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Every origin must be a valid URL',
        });
        return z.NEVER;
      }

      const isHttpProtocol = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
      if (!isHttpProtocol || parsedUrl.origin !== origin) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Every origin must be an http: or https: origin without path or trailing slash',
        });
        return z.NEVER;
      }
    }

    return origins;
  });

const rawApiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_VERSION: z.string().min(1).default('0.1.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ALLOWED_ORIGINS: corsAllowedOriginsSchema,
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(100),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3001'),
  WEB_APP_URL: z.string().url().default('http://localhost:5173'),
  MAGIC_LINK_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
  MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(10),
  MAX_TRANSACTION_AMOUNT_INR: z.coerce.number().int().positive().default(1_000_000),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1),
  WHATSAPP_APP_SECRET: z.string().min(1),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1),
  WHATSAPP_API_VERSION: z.string().min(1).default('v21.0'),
  WHATSAPP_API_BASE_URL: z.string().url().default('https://graph.facebook.com'),
  DATABASE_URL: z.string().url(),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

export interface ApiEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  APP_VERSION: string;
  LOG_LEVEL: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  CORS_ALLOWED_ORIGINS: string;
  corsAllowedOrigins: string[];
  RATE_LIMIT_WINDOW_MS: number;
  RATE_LIMIT_MAX_REQUESTS: number;
  API_PUBLIC_URL: string;
  WEB_APP_URL: string;
  MAGIC_LINK_RATE_LIMIT_WINDOW_MS: number;
  MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS: number;
  MAX_TRANSACTION_AMOUNT_INR: number;
  WHATSAPP_VERIFY_TOKEN: string;
  WHATSAPP_APP_SECRET: string;
  WHATSAPP_ACCESS_TOKEN: string;
  WHATSAPP_PHONE_NUMBER_ID: string;
  WHATSAPP_API_VERSION: string;
  WHATSAPP_API_BASE_URL: string;
  DATABASE_URL: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
}

export function parseEnv(raw: Record<string, string | undefined>): ApiEnv {
  const parsed = rawApiEnvSchema.parse(raw);
  return {
    NODE_ENV: parsed.NODE_ENV,
    PORT: parsed.PORT,
    APP_VERSION: parsed.APP_VERSION,
    LOG_LEVEL: parsed.LOG_LEVEL,
    CORS_ALLOWED_ORIGINS: parsed.CORS_ALLOWED_ORIGINS.join(','),
    corsAllowedOrigins: parsed.CORS_ALLOWED_ORIGINS,
    RATE_LIMIT_WINDOW_MS: parsed.RATE_LIMIT_WINDOW_MS,
    RATE_LIMIT_MAX_REQUESTS: parsed.RATE_LIMIT_MAX_REQUESTS,
    API_PUBLIC_URL: parsed.API_PUBLIC_URL.replace(/\/+$/, ''),
    WEB_APP_URL: parsed.WEB_APP_URL.replace(/\/+$/, ''),
    MAGIC_LINK_RATE_LIMIT_WINDOW_MS: parsed.MAGIC_LINK_RATE_LIMIT_WINDOW_MS,
    MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS: parsed.MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS,
    MAX_TRANSACTION_AMOUNT_INR: parsed.MAX_TRANSACTION_AMOUNT_INR,
    WHATSAPP_VERIFY_TOKEN: parsed.WHATSAPP_VERIFY_TOKEN,
    WHATSAPP_APP_SECRET: parsed.WHATSAPP_APP_SECRET,
    WHATSAPP_ACCESS_TOKEN: parsed.WHATSAPP_ACCESS_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: parsed.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_API_VERSION: parsed.WHATSAPP_API_VERSION,
    WHATSAPP_API_BASE_URL: parsed.WHATSAPP_API_BASE_URL.replace(/\/+$/, ''),
    DATABASE_URL: parsed.DATABASE_URL,
    SUPABASE_URL: parsed.SUPABASE_URL,
    SUPABASE_ANON_KEY: parsed.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: parsed.SUPABASE_SERVICE_ROLE_KEY,
  };
}

export function formatEnvValidationError(error: ZodError): string {
  const lines = error.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'ENV';
    return `  - ${field}: ${issue.message}`;
  });
  return `Invalid API environment configuration:\n${lines.join('\n')}\n`;
}

export function loadEnvOrExit(options?: { skipDotenv?: boolean }): ApiEnv {
  const shouldSkipDotenv =
    options?.skipDotenv === true || process.env.DOTENV_CONFIG_DISABLED === 'true';

  if (!shouldSkipDotenv) {
    dotenv.config({ quiet: true } as Parameters<typeof dotenv.config>[0]);
  }

  try {
    return parseEnv(process.env);
  } catch (error) {
    if (error instanceof ZodError) {
      process.stderr.write(formatEnvValidationError(error));
    } else {
      process.stderr.write('Invalid API environment configuration.\n');
    }
    process.exit(1);
  }
}
