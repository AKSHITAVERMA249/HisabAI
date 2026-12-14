import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntentResult } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createDbPool } from '../db/pool.js';
import { createErrorReporter, evaluateOperationalAlerts } from '../lib/observability.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import { createCustomerService } from '../modules/khata/customerService.js';
import { createLedgerService } from '../modules/khata/ledgerService.js';
import { getIstMonthString } from '../modules/khata/normalize.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type { WhatsAppButton, WhatsAppClient } from '../modules/whatsapp/whatsappClient.js';
import type { createInboundWhatsAppProcessor } from '../modules/whatsapp/inboundProcessor.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Spec10-Password!';

function createWhatsAppRecorder() {
  const sent: Array<
    | { kind: 'text'; to: string; body: string }
    | { kind: 'buttons'; to: string; body: string; buttons: WhatsAppButton[] }
    | { kind: 'list'; to: string; body: string; rowIds: string[] }
  > = [];

  const client: WhatsAppClient = {
    async sendText(to, body) {
      sent.push({ kind: 'text', to, body });
    },
    async sendButtons(to, body, buttons) {
      sent.push({ kind: 'buttons', to, body, buttons });
    },
    async sendList(to, options) {
      sent.push({ kind: 'list', to, body: options.body, rowIds: options.rows.map((r) => r.id) });
    },
    async sendTemplate() {
      // noop
    },
  };

  return { client, sent };
}

function createSaaSAIStub(): AIProvider {
  return {
    async extractIntent(input): Promise<IntentResult> {
      const msg = input.message.toLowerCase();
      if (msg.includes('balance')) {
        return {
          intent: 'check_balance',
          customer_name: 'Ramesh',
          confidence: 0.96,
        };
      }
      if (msg.includes('udhaar')) {
        return {
          intent: 'add_transaction',
          customer_name: 'Ramesh',
          amount: 100,
          transaction_type: 'CREDIT',
          currency: 'INR',
          confidence: 0.96,
          requires_confirmation: true,
        };
      }
      return {
        intent: 'unknown',
        confidence: 0.5,
      };
    },
    async transcribe() {
      return 'Ramesh ka balance kitna hai';
    },
  };
}

function buildSignedWhatsAppWebhook(params: {
  appSecret: string;
  fromDigits: string;
  messageId: string;
  message: Record<string, unknown>;
}) {
  const rawBody = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-spec10',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              messages: [
                {
                  from: params.fromDigits,
                  id: params.messageId,
                  timestamp: '1700000000',
                  ...params.message,
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const sig = computeMetaSignature(Buffer.from(rawBody, 'utf8'), params.appSecret);
  return { rawBody, sig };
}

describe('SPEC 10 SaaS readiness: subscriptions, metering, expiry, alerts, rate limits & 50x webhook load', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let app: ReturnType<typeof createApp>;
  let whatsappRecorder: ReturnType<typeof createWhatsAppRecorder>;
  let inboundProcessor: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

  let ownerToken: string;
  let ownerId: string;
  let ownerPhoneDigits: string;
  let businessId: string;
  let rameshId: string;

  const runSuffix = crypto.randomBytes(4).toString('hex');

  async function signInUser(email: string, phoneE164: string) {
    const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email,
      phone: phoneE164,
      password: TEST_PASSWORD,
      email_confirm: true,
      phone_confirm: true,
    });
    if (createError || !created.user) {
      throw new Error(`Failed creating test user: ${createError?.message ?? 'unknown'}`);
    }

    const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const { data: sessionData, error: signInError } = await client.auth.signInWithPassword({
      email,
      password: TEST_PASSWORD,
    });
    if (signInError || !sessionData.session) {
      throw new Error(`Failed signing in test user: ${signInError?.message ?? 'no session'}`);
    }
    return { id: created.user.id, token: sessionData.session.access_token };
  }

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '2000',
      WEBHOOK_RATE_LIMIT_MAX_REQUESTS: '1000',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
    whatsappRecorder = createWhatsAppRecorder();

    app = createApp({
      env,
      pool,
      whatsappClient: whatsappRecorder.client,
      aiProvider: createSaaSAIStub(),
      onWebhookProcessorReady(proc) {
        inboundProcessor = proc;
      },
    });

    const baseNum = BigInt(`9195${Math.floor(10000000 + Math.random() * 80000000)}`);
    ownerPhoneDigits = baseNum.toString();
    const ownerPhoneE164 = `+${ownerPhoneDigits}`;
    const owner = await signInUser(`s10-owner-${runSuffix}@hisabai.test`, ownerPhoneE164);
    ownerId = owner.id;
    ownerToken = owner.token;

    // Onboard a business via WhatsApp onboarding flow to verify free-trial creation automatically
    const onboardPhoneDigits = (baseNum + 1n).toString();
    const step1 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: onboardPhoneDigits,
      messageId: `wamid.s10.onb1.${runSuffix}`,
      message: { type: 'text', text: { body: 'Hi' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', step1.sig)
      .set('content-type', 'application/json')
      .send(step1.rawBody);
    await inboundProcessor?.waitForIdle();

    const step2 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: onboardPhoneDigits,
      messageId: `wamid.s10.onb2.${runSuffix}`,
      message: { type: 'text', text: { body: `Trial Kirana ${runSuffix}` } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', step2.sig)
      .set('content-type', 'application/json')
      .send(step2.rawBody);
    await inboundProcessor?.waitForIdle();

    const step3 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: onboardPhoneDigits,
      messageId: `wamid.s10.onb3.${runSuffix}`,
      message: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'shopkeeper', title: 'Kirana' } },
      },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', step3.sig)
      .set('content-type', 'application/json')
      .send(step3.rawBody);
    await inboundProcessor?.waitForIdle();

    const step4 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: onboardPhoneDigits,
      messageId: `wamid.s10.onb4.${runSuffix}`,
      message: { type: 'text', text: { body: 'skip' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', step4.sig)
      .set('content-type', 'application/json')
      .send(step4.rawBody);
    await inboundProcessor?.waitForIdle();

    // Seed primary test business for owner
    businessId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Spec10 Owner', 'hinglish')`,
      [ownerId, ownerPhoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, 'Spec10 Kirana', 'shopkeeper', 'trial')`,
      [businessId],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [businessId, ownerId],
    );
    await pool.query(
      `INSERT INTO public.subscriptions (business_id, plan_id, status, expires_at, trial_ends_at)
       VALUES ($1, 'trial', 'trialing', now() + interval '14 days', now() + interval '14 days')`,
      [businessId],
    );

    const customerService = createCustomerService(pool);
    const ledgerService = createLedgerService({ pool });
    const ctx = { businessId, actorId: ownerId, role: 'owner' as const };
    const ramesh = await customerService.create(ctx, { name: 'Ramesh' });
    rameshId = ramesh.id;
    await ledgerService.addCredit(ctx, {
      customerId: rameshId,
      amount: '500.00',
      description: 'Opening udhaar',
      idempotencyKey: `s10-init-${runSuffix}`,
    });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('creates default free-trial subscription on onboarding and lists active plans', async () => {
    const onboardedSub = await pool.query<{ plan_id: string; status: string }>(
      `SELECT s.plan_id, s.status
       FROM public.subscriptions s
       INNER JOIN public.businesses b ON b.id = s.business_id
       WHERE b.name = $1`,
      [`Trial Kirana ${runSuffix}`],
    );
    expect(onboardedSub.rows[0]).toEqual({
      plan_id: 'trial',
      status: 'trialing',
    });

    const plansRes = await request(app)
      .get('/api/subscriptions/plans')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(plansRes.status).toBe(200);
    expect(plansRes.body.plans.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining(['trial', 'starter', 'growth', 'dairy_pro']),
    );
  });

  it('blocks writes when subscription expired, still allows balance reads, shows renewal message, and restores writes after stub checkout', async () => {
    // Expire businessId's subscription
    await pool.query(
      `UPDATE public.subscriptions
       SET status = 'expired', expires_at = now() - interval '2 hours'
       WHERE business_id = $1`,
      [businessId],
    );

    // 1. API write is blocked (403)
    const blockedTxRes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-business-id', businessId)
      .send({
        customer_id: rameshId,
        transaction_type: 'CREDIT',
        amount: '100.00',
        idempotency_key: `exp-tx-${runSuffix}`,
      });
    expect(blockedTxRes.status).toBe(403);
    expect(blockedTxRes.body.error.details.reason).toBe('SUBSCRIPTION_EXPIRED');

    // 2. API balance read is STILL allowed with expired header hint
    const readRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-business-id', businessId);
    expect(readRes.status).toBe(200);
    expect(readRes.body.current_balance).toBe('500.00');
    expect(readRes.headers['x-hisabai-subscription-status']).toBe('expired');

    // 3. WhatsApp write intent blocked with renewal message
    whatsappRecorder.sent.length = 0;
    const writeWa = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerPhoneDigits,
      messageId: `wamid.s10.exp.write.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ko 100 udhaar likh do' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', writeWa.sig)
      .set('content-type', 'application/json')
      .send(writeWa.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent).toHaveLength(1);
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      'expire ho chuka hai',
    );

    // 4. WhatsApp read intent (check_balance) succeeds + shows renewal notice
    whatsappRecorder.sent.length = 0;
    const readWa = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerPhoneDigits,
      messageId: `wamid.s10.exp.read.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ka balance kitna hai' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', readWa.sig)
      .set('content-type', 'application/json')
      .send(readWa.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent.length).toBeGreaterThanOrEqual(2);
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      '₹500',
    );
    expect(whatsappRecorder.sent[1]!.kind === 'text' && whatsappRecorder.sent[1]!.body).toContain(
      'renew karein',
    );

    // 5. Stub billing checkout upgrades plan & immediately restores write access
    const checkoutRes = await request(app)
      .post('/api/subscriptions/checkout')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-business-id', businessId)
      .send({ plan_id: 'starter', activate_immediately: true });
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.checkout.provider).toBe('stub');
    expect(checkoutRes.body.subscription.plan_id).toBe('starter');
    expect(checkoutRes.body.subscription.status).toBe('active');
    expect(checkoutRes.body.subscription.is_expired).toBe(false);

    const restoredTxRes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-business-id', businessId)
      .send({
        customer_id: rameshId,
        transaction_type: 'CREDIT',
        amount: '100.00',
        description: 'Post-renewal udhaar',
        idempotency_key: `restored-tx-${runSuffix}`,
      });
    expect(restoredTxRes.status).toBe(201);
    expect(restoredTxRes.body.balance).toBe('600.00');
  });

  it('triggers soft warning at 80% usage and friendly block at 100% usage via WhatsApp', async () => {
    const currentMonth = getIstMonthString(new Date());
    // Starter plan has messages_per_month = 1000, ai_requests = 800
    await pool.query(
      `INSERT INTO public.usage_counters (
         business_id, period_month, whatsapp_messages_count, ai_requests_count, warned_wa_80, warned_ai_80
       )
       VALUES ($1, $2, 799, 10, false, false)
       ON CONFLICT (business_id, period_month) DO UPDATE
       SET whatsapp_messages_count = 799,
           ai_requests_count = 10,
           warned_wa_80 = false,
           warned_ai_80 = false`,
      [businessId, currentMonth],
    );

    // 800th message -> triggers 80% warning once alongside response
    whatsappRecorder.sent.length = 0;
    const msg80 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerPhoneDigits,
      messageId: `wamid.s10.80pct.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ka balance' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg80.sig)
      .set('content-type', 'application/json')
      .send(msg80.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent.some((m) => m.kind === 'text' && m.body.includes('80%+'))).toBe(
      true,
    );

    // Set WhatsApp messages to 100% (1000) -> blocked politely
    await pool.query(
      `UPDATE public.usage_counters
       SET whatsapp_messages_count = 1000
       WHERE business_id = $1 AND period_month = $2`,
      [businessId, currentMonth],
    );

    whatsappRecorder.sent.length = 0;
    const msg100 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerPhoneDigits,
      messageId: `wamid.s10.100pct.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ko 100 udhaar likh do' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg100.sig)
      .set('content-type', 'application/json')
      .send(msg100.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent).toHaveLength(1);
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      'limit (1000) poori ho gayi hai',
    );

    // Reset usage counter to low levels before concurrency test
    await pool.query(
      `UPDATE public.usage_counters
       SET whatsapp_messages_count = 10, ai_requests_count = 10, warned_wa_80 = false, warned_ai_80 = false
       WHERE business_id = $1 AND period_month = $2`,
      [businessId, currentMonth],
    );
  });

  it('sends subscription expiry notifications via token-guarded n8n endpoint and handles Sentry & operational alerts', async () => {
    // 1. Internal token required
    const noTok = await request(app).post('/api/internal/subscriptions/expiry-run');
    expect(noTok.status).toBe(401);

    // Mark businessId expiring in 2 days
    await pool.query(
      `UPDATE public.subscriptions
       SET expires_at = now() + interval '2 days', expiry_notified_at = NULL
       WHERE business_id = $1`,
      [businessId],
    );

    whatsappRecorder.sent.length = 0;
    const runRes = await request(app)
      .post('/api/internal/subscriptions/expiry-run')
      .set('Authorization', `Bearer ${env.INTERNAL_REMINDERS_TOKEN}`);
    expect(runRes.status).toBe(200);
    expect(runRes.body.notified).toBeGreaterThanOrEqual(1);
    expect(
      whatsappRecorder.sent.some(
        (m) => m.to === `+${ownerPhoneDigits}` && m.kind === 'text' && m.body.includes('expire'),
      ),
    ).toBe(true);

    // Running again immediately must not duplicate notification
    whatsappRecorder.sent.length = 0;
    const runRes2 = await request(app)
      .post('/api/internal/subscriptions/expiry-run')
      .set('Authorization', `Bearer ${env.INTERNAL_REMINDERS_TOKEN}`);
    expect(runRes2.status).toBe(200);
    expect(runRes2.body.notified).toBe(0);

    // Restore expires_at
    await pool.query(
      `UPDATE public.subscriptions SET expires_at = now() + interval '30 days' WHERE business_id = $1`,
      [businessId],
    );

    // 2. Sentry envelope reporter test
    const envelopes: string[] = [];
    const reporter = createErrorReporter({
      dsn: 'https://publictestkey@o12345.ingest.sentry.io/67890',
      environment: 'test',
      release: '1.0.0',
      fetchImpl: async (_url, init) => {
        envelopes.push(String(init?.body ?? ''));
        return new Response('{}', { status: 200 });
      },
    });
    expect(reporter.enabled).toBe(true);
    await reporter.captureException(new Error('Simulated 500 error'), {
      requestId: 'req-test-1',
      method: 'POST',
      path: '/api/transactions',
    });
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toContain('Simulated 500 error');

    // 3. Operational alert evaluator returns valid counts
    const alertSummary = await evaluateOperationalAlerts(pool, 24);
    expect(alertSummary.window_hours).toBe(24);
    expect(typeof alertSummary.failed_webhooks).toBe('number');
    expect(typeof alertSummary.failed_ai_requests).toBe('number');
  });

  it('handles 50 concurrent WhatsApp webhook deliveries with zero duplicates and p95 < 500ms, and enforces webhook rate limit', async () => {
    const latenciesMs: number[] = [];
    const sharedMessageIds = Array.from(
      { length: 10 },
      (_, idx) => `wamid.s10.load.${idx}.${runSuffix}`,
    );

    // Fire 50 concurrent webhook deliveries across 10 unique message_ids (5x duplicate storm each)
    await Promise.all(
      Array.from({ length: 50 }, async (_, idx) => {
        const msgId = sharedMessageIds[idx % 10]!;
        const signed = buildSignedWhatsAppWebhook({
          appSecret: env.WHATSAPP_APP_SECRET,
          fromDigits: ownerPhoneDigits,
          messageId: msgId,
          message: { type: 'text', text: { body: 'menu' } },
        });
        const t0 = performance.now();
        const res = await request(app)
          .post('/api/webhooks/whatsapp')
          .set('x-hub-signature-256', signed.sig)
          .set('content-type', 'application/json')
          .send(signed.rawBody);
        const elapsed = performance.now() - t0;
        latenciesMs.push(elapsed);
        expect(res.status).toBe(200);
        expect(res.headers['ratelimit'] ?? res.headers['ratelimit-limit']).toBeDefined();
      }),
    );

    await inboundProcessor?.waitForIdle();

    latenciesMs.sort((a, b) => a - b);
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95) - 1] ?? 0;
    expect(p95).toBeLessThan(500);

    // Exactly 10 rows inserted (0 duplicates from 50 concurrent deliveries)
    const msgCountRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM public.whatsapp_messages
       WHERE message_id = ANY($1::text[])`,
      [sharedMessageIds],
    );
    expect(msgCountRes.rows[0]?.cnt).toBe('10');

    // Verify dedicated webhook rate limiter triggers 429 when limit reached
    const strictApp = createApp({
      env: { ...env, WEBHOOK_RATE_LIMIT_MAX_REQUESTS: 2 },
      pool,
      whatsappClient: whatsappRecorder.client,
      aiProvider: createSaaSAIStub(),
    });
    const signed = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerPhoneDigits,
      messageId: `wamid.s10.rl.1.${runSuffix}`,
      message: { type: 'text', text: { body: 'menu' } },
    });
    const r1 = await request(strictApp)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', signed.sig)
      .set('content-type', 'application/json')
      .send(signed.rawBody);
    const r2 = await request(strictApp)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', signed.sig)
      .set('content-type', 'application/json')
      .send(signed.rawBody);
    const r3 = await request(strictApp)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', signed.sig)
      .set('content-type', 'application/json')
      .send(signed.rawBody);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe('RATE_LIMITED');
  });
});
