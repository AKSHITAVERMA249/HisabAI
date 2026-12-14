import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import { phoneToInternalEmail } from '../modules/onboarding/service.js';
import {
  createMagicLinkService,
  hashMagicToken,
  MAGIC_LINK_TTL_MS,
} from '../services/magicLink.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

describe('Magic link service & GET /api/auth/magic-link/:token integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let testUserId: string;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);

    const phone = `+9196${Math.floor(10000000 + Math.random() * 89999999)}`;
    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      phone,
      phone_confirm: true,
      email: phoneToInternalEmail(phone),
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new Error(`Failed creating magic-link test user: ${error?.message ?? 'unknown'}`);
    }
    testUserId = data.user.id;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('stores only SHA-256 hash in DB, exchanges once for a real Supabase session, and rejects second use & tampered tokens identically', async () => {
    const service = createMagicLinkService({ env, pool, supabaseAdmin });
    const { url } = await service.createMagicLink(testUserId);
    const rawToken = url.split('/api/auth/magic-link/')[1]!;
    expect(rawToken.length).toBeGreaterThanOrEqual(40);

    // DB stores hash only — raw token must not appear in magic_link_tokens
    const expectedHash = hashMagicToken(rawToken);
    const dbRow = await pool.query<{ token_hash: string; used_at: string | null }>(
      `SELECT token_hash, used_at::text FROM public.magic_link_tokens WHERE token_hash = $1`,
      [expectedHash],
    );
    expect(dbRow.rows.length).toBe(1);
    expect(dbRow.rows[0]?.token_hash).toBe(expectedHash);
    expect(dbRow.rows[0]?.token_hash).not.toBe(rawToken);
    expect(dbRow.rows[0]?.used_at).toBeNull();

    const rawLookup = await pool.query(
      `SELECT id FROM public.magic_link_tokens WHERE token_hash = $1`,
      [rawToken],
    );
    expect(rawLookup.rows.length).toBe(0);

    const app = createApp({ env, pool });

    // First use succeeds -> redirects to /login#access_token=...&refresh_token=...
    const firstUse = await request(app).get(`/api/auth/magic-link/${rawToken}`);
    expect(firstUse.status).toBe(302);
    const location = firstUse.headers['location'] ?? '';
    expect(location.startsWith(`${env.WEB_APP_URL}/login#`)).toBe(true);

    const fragment = new URLSearchParams(location.split('#')[1] ?? '');
    const accessToken = fragment.get('access_token');
    const refreshToken = fragment.get('refresh_token');
    expect(accessToken).toBeTruthy();
    expect(refreshToken).toBeTruthy();

    // Returned access_token is a genuine Supabase Auth JWT for testUserId
    const { data: verifiedUser, error: userErr } = await supabaseAdmin.auth.getUser(accessToken!);
    expect(userErr).toBeNull();
    expect(verifiedUser.user?.id).toBe(testUserId);

    // Second use fails with generic error redirect
    const secondUse = await request(app).get(`/api/auth/magic-link/${rawToken}`);
    expect(secondUse.status).toBe(302);
    expect(secondUse.headers['location']).toBe(`${env.WEB_APP_URL}/login?error=magic_link_invalid`);

    // Tampered token fails with identical generic error redirect
    const tampered = await request(app).get(`/api/auth/magic-link/${rawToken}tampered`);
    expect(tampered.status).toBe(302);
    expect(tampered.headers['location']).toBe(`${env.WEB_APP_URL}/login?error=magic_link_invalid`);
  });

  it('expires magic links after 15 minutes using fake timers', async () => {
    vi.useFakeTimers();
    const start = new Date('2026-12-14T12:00:00.000Z');
    vi.setSystemTime(start);

    const service = createMagicLinkService({
      env,
      pool,
      supabaseAdmin,
      now: () => new Date(),
    });

    const { url } = await service.createMagicLink(testUserId);
    const rawToken = url.split('/api/auth/magic-link/')[1]!;

    // Advance past 15 minutes
    vi.setSystemTime(new Date(start.getTime() + MAGIC_LINK_TTL_MS + 1000));

    const result = await service.consumeMagicLink(rawToken);
    expect(result).toEqual({ ok: false });
  });

  it('rate limits excessive requests to GET /api/auth/magic-link/:token', async () => {
    const tightEnv = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS: '2',
      MAGIC_LINK_RATE_LIMIT_WINDOW_MS: '60000',
    });

    const app = createApp({ env: tightEnv, pool });
    const fakeToken = crypto.randomBytes(16).toString('hex');

    const r1 = await request(app).get(`/api/auth/magic-link/${fakeToken}`);
    const r2 = await request(app).get(`/api/auth/magic-link/${fakeToken}`);
    const r3 = await request(app).get(`/api/auth/magic-link/${fakeToken}`);

    expect(r1.status).toBe(302);
    expect(r2.status).toBe(302);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe('RATE_LIMITED');
  });
});
