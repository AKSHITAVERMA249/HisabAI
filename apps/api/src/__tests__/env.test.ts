import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { formatEnvValidationError, parseEnv } from '../config/env.js';

const VALID_ENV = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  WHATSAPP_VERIFY_TOKEN: 'test-wa-verify-token',
  WHATSAPP_APP_SECRET: 'test-wa-app-secret',
  WHATSAPP_ACCESS_TOKEN: 'test-wa-access-token',
  WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
  GEMINI_API_KEY: 'test-gemini-api-key',
};

describe('API environment configuration', () => {
  it('parses valid env with defaults', () => {
    const env = parseEnv(VALID_ENV);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3001);
    expect(env.APP_VERSION).toBe('0.1.0');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.corsAllowedOrigins).toEqual(['http://localhost:5173', 'http://localhost:5175']);
    expect(env.RATE_LIMIT_WINDOW_MS).toBe(60_000);
    expect(env.RATE_LIMIT_MAX_REQUESTS).toBe(100);
    expect(env.DATABASE_URL).toBe(VALID_ENV.DATABASE_URL);
    expect(env.SUPABASE_URL).toBe(VALID_ENV.SUPABASE_URL);
    expect(env.SUPABASE_ANON_KEY).toBe(VALID_ENV.SUPABASE_ANON_KEY);
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe(VALID_ENV.SUPABASE_SERVICE_ROLE_KEY);
  });

  it('requires explicit demo checkout opt-in for a production-mode staging server', () => {
    expect(parseEnv({ ...VALID_ENV, NODE_ENV: 'production' }).ALLOW_DEMO_CHECKOUT).toBe(false);
    expect(
      parseEnv({ ...VALID_ENV, NODE_ENV: 'production', ALLOW_DEMO_CHECKOUT: 'true' })
        .ALLOW_DEMO_CHECKOUT,
    ).toBe(true);
    expect(parseEnv(VALID_ENV).ALLOW_DEMO_CHECKOUT).toBe(true);
  });

  it('parses comma-separated CORS_ALLOWED_ORIGINS', () => {
    const env = parseEnv({
      ...VALID_ENV,
      CORS_ALLOWED_ORIGINS: ' http://localhost:5173 , https://app.hisabai.in ',
    });

    expect(env.corsAllowedOrigins).toEqual(['http://localhost:5173', 'https://app.hisabai.in']);
  });

  it('rejects invalid CORS_ALLOWED_ORIGINS values', () => {
    expect(() =>
      parseEnv({
        ...VALID_ENV,
        CORS_ALLOWED_ORIGINS: ' , ',
      }),
    ).toThrow(ZodError);

    expect(() =>
      parseEnv({
        ...VALID_ENV,
        CORS_ALLOWED_ORIGINS: 'ftp://localhost:5173',
      }),
    ).toThrow(ZodError);

    expect(() =>
      parseEnv({
        ...VALID_ENV,
        CORS_ALLOWED_ORIGINS: 'http://localhost:5173/',
      }),
    ).toThrow(ZodError);

    expect(() =>
      parseEnv({
        ...VALID_ENV,
        CORS_ALLOWED_ORIGINS: 'not-a-url',
      }),
    ).toThrow(ZodError);
  });

  it('fails clearly when required variables are missing without leaking secret values', () => {
    let caught: unknown;
    try {
      parseEnv({
        SUPABASE_ANON_KEY: 'super-secret-anon-value',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ZodError);
    const message = formatEnvValidationError(caught as ZodError);

    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('SUPABASE_URL');
    expect(message).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(message).not.toContain('super-secret-anon-value');
  });

  it('exits 1 in subprocess when required vars are missing and dotenv is disabled', () => {
    const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const secretSentinel = 'secret-sentinel-value-should-not-leak';

    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '-e',
        "import { loadEnvOrExit } from './src/config/env.ts'; loadEnvOrExit();",
      ],
      {
        cwd: apiRoot,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          DOTENV_CONFIG_DISABLED: 'true',
          NODE_ENV: 'test',
          DATABASE_URL: secretSentinel,
        },
      },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid API environment configuration');
    expect(result.stderr).toContain('DATABASE_URL');
    expect(result.stderr).toContain('SUPABASE_URL');
    expect(result.stderr).toContain('SUPABASE_ANON_KEY');
    expect(result.stderr).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(result.stderr).not.toContain(secretSentinel);
  });
});
