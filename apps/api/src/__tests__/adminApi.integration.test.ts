import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { checkDbConnection, createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import type { WhatsAppMediaClient } from '../modules/whatsapp/mediaClient.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type { WhatsAppClient } from '../modules/whatsapp/whatsappClient.js';
import { createMagicLinkService } from '../services/magicLink.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Admin-Test-Password-2026!';

function decodeBase32(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid base32 character: ${ch}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(secret: string, timestampMs = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

async function createUserSession(
  env: ApiEnv,
  supabaseAdmin: SupabaseClient,
  opts: { email: string; phone?: string },
): Promise<{
  id: string;
  client: SupabaseClient;
  aal1Token: string;
}> {
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email: opts.email,
    phone: opts.phone,
    password: TEST_PASSWORD,
    email_confirm: true,
    phone_confirm: Boolean(opts.phone),
  });
  if (createError || !created.user) {
    throw new Error(`Failed creating admin test user: ${createError?.message ?? 'unknown'}`);
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  const { data: signedIn, error: signInError } = await client.auth.signInWithPassword({
    email: opts.email,
    password: TEST_PASSWORD,
  });
  if (signInError || !signedIn.session) {
    throw new Error(`Failed signing in admin test user: ${signInError?.message ?? 'unknown'}`);
  }

  return {
    id: created.user.id,
    client,
    aal1Token: signedIn.session.access_token,
  };
}

async function enrollAndVerifyTotp(client: SupabaseClient): Promise<string> {
  const { data: enrollData, error: enrollError } = await client.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: `Admin Test ${crypto.randomBytes(2).toString('hex')}`,
  });
  if (enrollError || !enrollData) {
    throw new Error(`MFA enroll failed: ${enrollError?.message ?? 'unknown'}`);
  }

  const { data: challengeData, error: challengeErr } = await client.auth.mfa.challenge({
    factorId: enrollData.id,
  });
  if (challengeErr || !challengeData) {
    throw new Error(`MFA challenge failed: ${challengeErr?.message ?? 'unknown'}`);
  }

  const code = generateTotpCode(enrollData.totp.secret);
  const { data: verifyData, error: verifyErr } = await client.auth.mfa.verify({
    factorId: enrollData.id,
    challengeId: challengeData.id,
    code,
  });
  if (verifyErr || !verifyData?.access_token) {
    throw new Error(`MFA verify failed: ${verifyErr?.message ?? 'unknown'}`);
  }

  return verifyData.access_token;
}

function createRecordingWhatsAppClient() {
  const texts: Array<{ to: string; body: string }> = [];
  const client: WhatsAppClient = {
    async sendText(to, body) {
      texts.push({ to, body });
    },
    async sendButtons(to, body) {
      texts.push({ to, body });
    },
    async sendList(to, options) {
      texts.push({ to, body: options.body });
    },
    async sendTemplate(to, options) {
      texts.push({ to, body: options.name });
    },
  };
  return { client, texts };
}

function createSimpleAIProvider(): AIProvider {
  return {
    async extractIntent(input) {
      const m = /([a-zA-Z]+)\s+ko\s+(\d+)\s+udhaar/i.exec(input.message);
      if (m) {
        return {
          intent: 'add_transaction',
          customer_name: m[1]!,
          amount: m[2]!,
          transaction_type: 'CREDIT',
          currency: 'INR',
          confidence: 0.95,
          requires_confirmation: true,
          missing_fields: [],
        };
      }
      return { intent: 'unknown', confidence: 0.2, missing_fields: [] };
    },
    async transcribe() {
      return '';
    },
  };
}

function createNoopMediaClient(): WhatsAppMediaClient {
  return {
    async downloadMedia() {
      return { buffer: Buffer.alloc(0), mimeType: 'audio/ogg' };
    },
  };
}

function buildWaPayload(phoneDigits: string, messageId: string, textBody: string) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-admin-test',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              messages: [
                {
                  from: phoneDigits,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: textBody },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

describe('SPEC 07 Super Admin RBAC, TOTP MFA, Support Grants & Suspension integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let app: Express;
  let processorRef: { waitForIdle(): Promise<void> } | undefined;
  const waRecorder = createRecordingWhatsAppClient();

  let superAdminUser: { id: string; aal1Token: string; aal2Token: string };
  let supportAdminUser: { id: string; aal1Token: string; aal2Token: string; adminRowId: string };
  let regularUser: { id: string; aal1Token: string; aal2Token: string };
  let ownerPhoneDigits: string;
  let ownerPhoneE164: string;
  let tenantBizId: string;
  let customerId: string;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '1000',
    });

    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
    app = createApp({
      env,
      pool,
      checkDb: () => checkDbConnection(pool),
      whatsappClient: waRecorder.client,
      aiProvider: createSimpleAIProvider(),
      mediaClient: createNoopMediaClient(),
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    const suffix = crypto.randomBytes(4).toString('hex');
    const randDigits = String(Math.floor(1000000000 + Math.random() * 8000000000));
    ownerPhoneDigits = `91${randDigits}`;
    ownerPhoneE164 = `+${ownerPhoneDigits}`;

    const superAuth = await createUserSession(env, supabaseAdmin, {
      email: `super-admin-${suffix}@hisabai.test`,
      phone: `+91${String(Math.floor(1000000000 + Math.random() * 8000000000))}`,
    });
    const supportAuth = await createUserSession(env, supabaseAdmin, {
      email: `support-admin-${suffix}@hisabai.test`,
      phone: `+91${String(Math.floor(1000000000 + Math.random() * 8000000000))}`,
    });
    const regularAuth = await createUserSession(env, supabaseAdmin, {
      email: `regular-owner-${suffix}@hisabai.test`,
      phone: ownerPhoneE164,
    });

    const [superAal2, supportAal2, regularAal2] = await Promise.all([
      enrollAndVerifyTotp(superAuth.client),
      enrollAndVerifyTotp(supportAuth.client),
      enrollAndVerifyTotp(regularAuth.client),
    ]);

    superAdminUser = { id: superAuth.id, aal1Token: superAuth.aal1Token, aal2Token: superAal2 };
    regularUser = { id: regularAuth.id, aal1Token: regularAuth.aal1Token, aal2Token: regularAal2 };

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Tenant Owner', 'hinglish')`,
      [regularUser.id, ownerPhoneE164],
    );

    const adminInsert = await pool.query<{ id: string; user_id: string }>(
      `INSERT INTO public.platform_admins (user_id, role, is_active)
       VALUES
         ($1, 'super_admin', true),
         ($2, 'support', true)
       RETURNING id, user_id`,
      [superAuth.id, supportAuth.id],
    );
    const supportRow = adminInsert.rows.find((r) => r.user_id === supportAuth.id)!;
    supportAdminUser = {
      id: supportAuth.id,
      aal1Token: supportAuth.aal1Token,
      aal2Token: supportAal2,
      adminRowId: supportRow.id,
    };

    tenantBizId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, 'Sita Dairy Depot', 'dairy', 'active')`,
      [tenantBizId],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [tenantBizId, regularUser.id],
    );

    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${regularUser.aal1Token}`)
      .set('X-Business-Id', tenantBizId)
      .send({ name: 'Gopal', phone: '9876543001' });
    expect(custRes.status).toBe(201);
    customerId = custRes.body.customer.id as string;

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${regularUser.aal1Token}`)
      .set('X-Business-Id', tenantBizId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: '900.00',
        description: 'Milk bill',
        idempotency_key: `seed-admin-tx-${suffix}`,
      });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('returns 403 for non-admin users across all /api/admin/* endpoints even with MFA aal2', async () => {
    const endpoints: Array<{
      method: 'get' | 'post';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'get', path: '/api/admin/me' },
      { method: 'get', path: '/api/admin/overview' },
      { method: 'get', path: '/api/admin/tenants' },
      { method: 'get', path: '/api/admin/users' },
      { method: 'get', path: '/api/admin/ai' },
      { method: 'get', path: '/api/admin/whatsapp' },
      { method: 'get', path: '/api/admin/audit-logs' },
      { method: 'get', path: '/api/admin/admins' },
      { method: 'get', path: '/api/admin/grants' },
      { method: 'get', path: `/api/admin/tenants/${tenantBizId}/customers` },
      { method: 'get', path: `/api/admin/tenants/${tenantBizId}/ledger` },
      {
        method: 'post',
        path: `/api/admin/tenants/${tenantBizId}/suspend`,
        body: { reason: 'test' },
      },
      {
        method: 'post',
        path: `/api/admin/tenants/${tenantBizId}/activate`,
        body: { reason: 'test' },
      },
      {
        method: 'post',
        path: `/api/admin/users/${regularUser.id}/disable`,
        body: { reason: 'test' },
      },
      {
        method: 'post',
        path: '/api/admin/grants',
        body: { business_id: tenantBizId, reason: 'test', duration_minutes: 30 },
      },
    ];

    for (const ep of endpoints) {
      const req = request(app)
        [ep.method](ep.path)
        .set('Authorization', `Bearer ${regularUser.aal2Token}`);
      const res = ep.body ? await req.send(ep.body) : await req;
      expect(res.status, `Expected 403 for ${ep.method.toUpperCase()} ${ep.path}`).toBe(403);
    }
  });

  it('rejects platform admin sessions without TOTP MFA (aal1) and grants access after MFA verification (aal2)', async () => {
    const noMfaMe = await request(app)
      .get('/api/admin/me')
      .set('Authorization', `Bearer ${superAdminUser.aal1Token}`);
    expect(noMfaMe.status).toBe(403);
    expect(noMfaMe.body.error.code).toBe('MFA_REQUIRED');

    const noMfaOverview = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${superAdminUser.aal1Token}`);
    expect(noMfaOverview.status).toBe(403);

    const withMfaMe = await request(app)
      .get('/api/admin/me')
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`);
    expect(withMfaMe.status).toBe(200);
    expect(withMfaMe.body.admin.role).toBe('super_admin');

    const overviewRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.businesses.total).toBeGreaterThanOrEqual(1);
    expect(overviewRes.body.health.connected).toBe(true);

    const tenantsRes = await request(app)
      .get('/api/admin/tenants?q=Sita Dairy')
      .set('Authorization', `Bearer ${supportAdminUser.aal2Token}`);
    expect(tenantsRes.status).toBe(200);
    expect(tenantsRes.body.tenants[0]).toMatchObject({
      id: tenantBizId,
      name: 'Sita Dairy Depot',
      status: 'active',
    });
    expect(tenantsRes.body.tenants[0].customers).toBeUndefined();
  });

  it('denies and audit-logs private tenant data reads without a grant, then allows and audit-logs reads with an active grant', async () => {
    const deniedCust = await request(app)
      .get(`/api/admin/tenants/${tenantBizId}/customers`)
      .set('Authorization', `Bearer ${supportAdminUser.aal2Token}`);
    expect(deniedCust.status).toBe(403);
    expect(deniedCust.body.error.code).toBe('SUPPORT_GRANT_REQUIRED');

    const deniedLedger = await request(app)
      .get(`/api/admin/tenants/${tenantBizId}/ledger`)
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`);
    expect(deniedLedger.status).toBe(403);

    const deniedAuditRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM public.audit_logs
       WHERE business_id = $1
         AND action = 'admin.private_data_access_denied'`,
      [tenantBizId],
    );
    expect(Number(deniedAuditRes.rows[0]?.count ?? '0')).toBe(2);

    const grantRes = await request(app)
      .post('/api/admin/grants')
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`)
      .send({
        admin_id: supportAdminUser.adminRowId,
        business_id: tenantBizId,
        reason: 'Customer support ticket #404',
        duration_minutes: 30,
      });
    expect(grantRes.status).toBe(201);
    const grantId = grantRes.body.grant.id as string;

    const grantedCust = await request(app)
      .get(`/api/admin/tenants/${tenantBizId}/customers`)
      .set('Authorization', `Bearer ${supportAdminUser.aal2Token}`);
    expect(grantedCust.status).toBe(200);
    expect(grantedCust.body.customers[0].name).toBe('Gopal');
    expect(grantedCust.body.grant.id).toBe(grantId);

    const grantedLedger = await request(app)
      .get(`/api/admin/tenants/${tenantBizId}/ledger?customer_id=${customerId}`)
      .set('Authorization', `Bearer ${supportAdminUser.aal2Token}`);
    expect(grantedLedger.status).toBe(200);
    expect(grantedLedger.body.statement.current_balance).toBe('900.00');

    const accessedAuditRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM public.audit_logs
       WHERE business_id = $1
         AND action = 'admin.private_data_accessed'`,
      [tenantBizId],
    );
    expect(Number(accessedAuditRes.rows[0]?.count ?? '0')).toBe(2);

    const revokeRes = await request(app)
      .post(`/api/admin/grants/${grantId}/revoke`)
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`)
      .send({});
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .get(`/api/admin/tenants/${tenantBizId}/customers`)
      .set('Authorization', `Bearer ${supportAdminUser.aal2Token}`);
    expect(afterRevoke.status).toBe(403);
  });

  it('blocks WhatsApp operations with a friendly message when a business is suspended, and supports disabling users', async () => {
    const suspendRes = await request(app)
      .post(`/api/admin/tenants/${tenantBizId}/suspend`)
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`)
      .send({ reason: 'Unusual activity check' });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.business.status).toBe('suspended');

    const waPayload = buildWaPayload(
      ownerPhoneDigits,
      `wamid.susp.${crypto.randomUUID()}`,
      'Gopal ko 200 udhaar',
    );
    const sig = computeMetaSignature(Buffer.from(waPayload, 'utf8'), env.WHATSAPP_APP_SECRET);
    const waRes = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig)
      .send(waPayload);
    expect(waRes.status).toBe(200);
    await processorRef!.waitForIdle();

    expect(waRecorder.texts.at(-1)?.body).toContain('temporarily suspend');

    const apiWhileSuspended = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${regularUser.aal1Token}`)
      .set('x-business-id', tenantBizId)
      .send({ name: 'Suspended Attempt' });
    expect(apiWhileSuspended.status).toBe(403);
    expect(String(apiWhileSuspended.body?.error?.message ?? '')).toContain('suspended');

    const activateRes = await request(app)
      .post(`/api/admin/tenants/${tenantBizId}/activate`)
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`)
      .send({ reason: 'Cleared check' });
    expect(activateRes.status).toBe(200);
    expect(activateRes.body.business.status).toBe('active');

    // Disable owner user and verify API + magic link rejection
    const magicService = createMagicLinkService({ env, pool, supabaseAdmin });
    const { url } = await magicService.createMagicLink(regularUser.id);
    const rawToken = url.split('/api/auth/magic-link/')[1]!;

    const disableRes = await request(app)
      .post(`/api/admin/users/${regularUser.id}/disable`)
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`)
      .send({ reason: 'User requested account freeze' });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.user.disabled_at).toBeTruthy();

    const meWhileDisabled = await request(app)
      .get('/api/me')
      .set('Authorization', `Bearer ${regularUser.aal1Token}`);
    expect([401, 403]).toContain(meWhileDisabled.status);

    const magicWhileDisabled = await magicService.consumeMagicLink(rawToken);
    expect(magicWhileDisabled.ok).toBe(false);

    const auditViewer = await request(app)
      .get('/api/admin/audit-logs?action=admin.')
      .set('Authorization', `Bearer ${superAdminUser.aal2Token}`);
    expect(auditViewer.status).toBe(200);
    expect(auditViewer.body.logs.length).toBeGreaterThanOrEqual(4);
  });
});
