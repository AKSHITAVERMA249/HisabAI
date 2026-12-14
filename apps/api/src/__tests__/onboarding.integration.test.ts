import crypto from 'node:crypto';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createDbPool } from '../db/pool.js';
import { LOG_REDACT_PATHS } from '../lib/logger.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import { createOnboardingService, phoneToInternalEmail } from '../modules/onboarding/service.js';
import { createMagicLinkService } from '../services/magicLink.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

function uniqueIndianPhone(): string {
  const random8 = Math.floor(10000000 + Math.random() * 89999999);
  return `+9197${random8}`;
}

describe('Onboarding completion, idempotency, existing users & log redaction', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;

  beforeAll(() => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('recovers cleanly from a simulated failure between step 1 (auth user) and step 2 (DB tx) without duplicating rows', async () => {
    const phone = uniqueIndianPhone();
    let shouldFailTx = true;

    const magicLinkService = createMagicLinkService({ env, pool, supabaseAdmin });
    const service = createOnboardingService({
      pool,
      supabaseAdmin,
      createMagicLink: magicLinkService.createMagicLink,
      beforeCompletionTx: async () => {
        if (shouldFailTx) {
          shouldFailTx = false;
          throw new Error('simulated transient DB outage between step 1 and step 2');
        }
      },
    });

    await service.handleOnboardingMessage({ phone_e164: phone, kind: 'text', value: 'Hi' });
    await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Laxmi Kirana',
    });
    await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'button',
      value: 'shopkeeper',
    });

    // Attempt 1: fails between step 1 (auth user created) and step 2 (DB transaction)
    const failedAttempt = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'skip',
    });
    expect(failedAttempt.state).toBe('ASK_FIRST_ENTRY');
    expect(failedAttempt.magicLinkUrl).toBeUndefined();

    // Verify no orphan profile or business was written
    const midProfiles = await pool.query(
      `SELECT id FROM public.users_profile WHERE phone_e164 = $1`,
      [phone],
    );
    expect(midProfiles.rows.length).toBe(0);

    // Attempt 2 (retry): reuses auth user and commits exactly 1 profile, business, owner membership, and audit log
    const retryAttempt = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'skip',
    });
    expect(retryAttempt.state).toBe('COMPLETED');
    expect(retryAttempt.magicLinkUrl).toContain('/api/auth/magic-link/');
    expect(retryAttempt.userId).toBeDefined();
    expect(retryAttempt.businessId).toBeDefined();

    const authCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM auth.users WHERE email = $1`,
      [phoneToInternalEmail(phone)],
    );
    expect(Number(authCount.rows[0]?.count)).toBe(1);

    const profileCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.users_profile WHERE phone_e164 = $1`,
      [phone],
    );
    expect(Number(profileCount.rows[0]?.count)).toBe(1);

    const memberRes = await pool.query<{ business_id: string; role: string; status: string }>(
      `SELECT business_id, role::text, status::text
       FROM public.business_members
       WHERE user_id = $1`,
      [retryAttempt.userId],
    );
    expect(memberRes.rows).toEqual([
      {
        business_id: retryAttempt.businessId,
        role: 'owner',
        status: 'active',
      },
    ]);

    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM public.audit_logs WHERE business_id = $1`,
      [retryAttempt.businessId],
    );
    expect(auditRes.rows.map((r) => r.action)).toContain('business.created');
  });

  it('handles existing 1-business users, "naya business" creation, and 2-business selection prompts', async () => {
    const phone = uniqueIndianPhone();
    const magicLinkService = createMagicLinkService({ env, pool, supabaseAdmin });
    const service = createOnboardingService({
      pool,
      supabaseAdmin,
      createMagicLink: magicLinkService.createMagicLink,
    });

    // Onboard first business
    await service.handleOnboardingMessage({ phone_e164: phone, kind: 'text', value: 'Hi' });
    await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Verma Kirana',
    });
    await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'button',
      value: 'shopkeeper',
    });
    const firstDone = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Suresh 250',
    });
    expect(firstDone.state).toBe('COMPLETED');

    // Existing user with 1 business gets business context + magic link
    const singleExisting = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Hi',
    });
    expect(singleExisting.state).toBe('COMPLETED');
    expect(singleExisting.reply.body).toContain('Verma Kirana');
    expect(singleExisting.magicLinkUrl).toContain('/api/auth/magic-link/');

    // Explicit "naya business" enters ASK_SHOP_NAME
    const nayaStart = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'naya business',
    });
    expect(nayaStart.state).toBe('ASK_SHOP_NAME');

    await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Verma Dairy',
    });
    await service.handleOnboardingMessage({ phone_e164: phone, kind: 'button', value: 'dairy' });
    const secondDone = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'baad mein',
    });
    expect(secondDone.state).toBe('COMPLETED');
    expect(secondDone.businessId).not.toBe(firstDone.businessId);

    // Existing user with 2 businesses receives selection prompt listing both names
    const multiExisting = await service.handleOnboardingMessage({
      phone_e164: phone,
      kind: 'text',
      value: 'Hi',
    });
    expect(multiExisting.state).toBe('COMPLETED');
    expect(multiExisting.existingBusinesses?.map((b) => b.name)).toEqual([
      'Verma Kirana',
      'Verma Dairy',
    ]);
    expect(multiExisting.reply.body).toContain('1. Verma Kirana');
    expect(multiExisting.reply.body).toContain('2. Verma Dairy');
  });

  it('never leaks raw magic-link tokens or phone numbers into Pino logs', async () => {
    const logStream = new PassThrough();
    let capturedLogs = '';
    logStream.on('data', (chunk: Buffer) => {
      capturedLogs += chunk.toString('utf8');
    });

    const testLogger = pino(
      {
        level: 'info',
        redact: {
          paths: LOG_REDACT_PATHS,
          censor: '[REDACTED]',
        },
      },
      logStream,
    );

    const secretRawToken = `raw_token_${crypto.randomBytes(12).toString('hex')}`;
    const secretPhone = '+919811223344';

    testLogger.info(
      {
        phone: secretPhone,
        phone_e164: secretPhone,
        phoneNumber: secretPhone,
        token: secretRawToken,
        rawToken: secretRawToken,
        magicLinkUrl: `http://localhost:3001/api/auth/magic-link/${secretRawToken}`,
        nested: {
          phone_e164: secretPhone,
          token: secretRawToken,
        },
      },
      'Onboarding trace check',
    );

    const app = createApp({
      env,
      logger: testLogger,
      pool,
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    await request(app).get(`/api/auth/magic-link/${secretRawToken}`);

    expect(capturedLogs).toContain('/api/auth/magic-link/[REDACTED]');
    expect(capturedLogs).not.toContain(secretRawToken);
    expect(capturedLogs).not.toContain(secretPhone);
  });
});
