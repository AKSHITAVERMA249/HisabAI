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
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import { createCustomerService } from '../modules/khata/customerService.js';
import { createLedgerService } from '../modules/khata/ledgerService.js';
import {
  computeMockPaymentSignature,
  createMockPaymentProvider,
} from '../modules/payments/mockProvider.js';
import { createPaymentService } from '../modules/payments/paymentService.js';
import { createReminderService } from '../modules/reminders/reminderService.js';
import type { DbPoolLike } from '../services/auditLog.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type {
  WhatsAppButton,
  WhatsAppClient,
  WhatsAppTemplateOptions,
} from '../modules/whatsapp/whatsappClient.js';
import type { createInboundWhatsAppProcessor } from '../modules/whatsapp/inboundProcessor.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Spec08-Password!';

function createWhatsAppRecorder() {
  const sent: Array<
    | { kind: 'text'; to: string; body: string }
    | { kind: 'buttons'; to: string; body: string; buttons: WhatsAppButton[] }
    | { kind: 'list'; to: string; body: string; rowIds: string[] }
    | { kind: 'template'; to: string; template: WhatsAppTemplateOptions }
  > = [];

  const client: WhatsAppClient = {
    async sendText(to, body) {
      sent.push({ kind: 'text', to, body });
    },
    async sendButtons(to, body, buttons) {
      sent.push({ kind: 'buttons', to, body, buttons });
    },
    async sendList(to, options) {
      sent.push({
        kind: 'list',
        to,
        body: options.body,
        rowIds: options.rows.map((r) => r.id),
      });
    },
    async sendTemplate(to, options) {
      sent.push({ kind: 'template', to, template: options });
    },
  };

  return { client, sent };
}

function createStubAIProvider(): AIProvider {
  return {
    async extractIntent(input): Promise<IntentResult> {
      const normalized = input.message.toLowerCase();
      if (normalized.includes('reminder bhejo') && normalized.includes('ramesh')) {
        return {
          intent: 'send_reminder',
          customer_name: 'Ramesh',
          confidence: 0.96,
        };
      }
      if (normalized.includes('reminder bhejo') && normalized.includes('suresh')) {
        return {
          intent: 'send_reminder',
          customer_name: 'Suresh',
          confidence: 0.96,
        };
      }
      return {
        intent: 'unknown',
        confidence: 0.5,
      };
    },
    async transcribe() {
      return 'Ramesh ko reminder bhejo';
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
        id: 'waba-spec08',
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

describe('SPEC 08 Reminders and Payments acceptance integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let app: ReturnType<typeof createApp>;
  let whatsappRecorder: ReturnType<typeof createWhatsAppRecorder>;
  let inboundProcessor: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

  let ownerAToken: string;
  let staffAToken: string;
  let ownerAId: string;
  let staffAId: string;
  let ownerAPhoneDigits: string;
  let businessAId: string;
  let businessBId: string;

  let rameshId: string;
  let sureshId: string;
  let mohanId: string;
  let deepakId: string;
  let kiranId: string;

  let rameshPhone: string;
  let sureshPhone: string;
  let mohanPhone: string;
  let deepakPhone: string;
  let kiranPhone: string;

  let rameshLinkId: string;
  let partialPaymentId: string;

  const runSuffix = crypto.randomBytes(4).toString('hex');

  async function signInUser(
    email: string,
    phoneE164: string,
  ): Promise<{ id: string; token: string }> {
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
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
    const { data: sessionData, error: signInError } = await client.auth.signInWithPassword({
      email,
      password: TEST_PASSWORD,
    });
    if (signInError || !sessionData.session) {
      throw new Error(`Failed signing in test user: ${signInError?.message ?? 'no session'}`);
    }

    return {
      id: created.user.id,
      token: sessionData.session.access_token,
    };
  }

  function signPaymentBody(body: Record<string, unknown>) {
    const rawBody = JSON.stringify(body);
    const sig = computeMockPaymentSignature(
      Buffer.from(rawBody, 'utf8'),
      env.PAYMENT_WEBHOOK_SECRET,
    );
    return { rawBody, sig };
  }

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '1000',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
    whatsappRecorder = createWhatsAppRecorder();

    app = createApp({
      env,
      pool,
      whatsappClient: whatsappRecorder.client,
      aiProvider: createStubAIProvider(),
      onWebhookProcessorReady(proc) {
        inboundProcessor = proc;
      },
    });

    const baseNum = BigInt(`9197${Math.floor(10000000 + Math.random() * 80000000)}`);
    ownerAPhoneDigits = baseNum.toString();
    const ownerAPhoneE164 = `+${ownerAPhoneDigits}`;
    const staffAPhoneE164 = `+${(baseNum + 1n).toString()}`;
    const ownerBPhoneE164 = `+${(baseNum + 2n).toString()}`;

    const ownerA = await signInUser(`s08-owner-a-${runSuffix}@hisabai.test`, ownerAPhoneE164);
    const staffA = await signInUser(`s08-staff-a-${runSuffix}@hisabai.test`, staffAPhoneE164);
    const ownerB = await signInUser(`s08-owner-b-${runSuffix}@hisabai.test`, ownerBPhoneE164);

    ownerAId = ownerA.id;
    ownerAToken = ownerA.token;
    staffAId = staffA.id;
    staffAToken = staffA.token;

    businessAId = crypto.randomUUID();
    businessBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Spec08 Owner A', 'hinglish'),
         ($3, $4, 'Spec08 Staff A', 'hinglish'),
         ($5, $6, 'Spec08 Owner B', 'hinglish')`,
      [ownerAId, ownerAPhoneE164, staffAId, staffAPhoneE164, ownerB.id, ownerBPhoneE164],
    );

    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Verma Kirana Store', 'shopkeeper', 'active'),
         ($2, 'Other Dairy', 'dairy', 'active')`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'staff', 'active'),
         ($4, $5, 'owner', 'active')`,
      [businessAId, ownerAId, staffAId, businessBId, ownerB.id],
    );

    const customerService = createCustomerService(pool);
    const ledgerService = createLedgerService({ pool });
    const ctxA = { businessId: businessAId, actorId: ownerAId, role: 'owner' as const };

    rameshPhone = `+${(baseNum + 10n).toString()}`;
    sureshPhone = `+${(baseNum + 11n).toString()}`;
    mohanPhone = `+${(baseNum + 12n).toString()}`;
    deepakPhone = `+${(baseNum + 13n).toString()}`;
    kiranPhone = `+${(baseNum + 14n).toString()}`;

    const ramesh = await customerService.create(ctxA, { name: 'Ramesh', phone: rameshPhone });
    const suresh = await customerService.create(ctxA, { name: 'Suresh', phone: sureshPhone });
    const mohan = await customerService.create(ctxA, { name: 'Mohan', phone: mohanPhone });
    const deepak = await customerService.create(ctxA, { name: 'Deepak', phone: deepakPhone });
    const kiran = await customerService.create(ctxA, { name: 'Kiran', phone: kiranPhone });

    rameshId = ramesh.id;
    sureshId = suresh.id;
    mohanId = mohan.id;
    deepakId = deepak.id;
    kiranId = kiran.id;

    await ledgerService.addCredit(ctxA, {
      customerId: rameshId,
      amount: '1000.00',
      description: 'Monthly ration',
      idempotencyKey: `s08-init-ramesh-${runSuffix}`,
    });
    await ledgerService.addCredit(ctxA, {
      customerId: sureshId,
      amount: '500.00',
      description: 'Groceries',
      idempotencyKey: `s08-init-suresh-${runSuffix}`,
    });
    await ledgerService.addCredit(ctxA, {
      customerId: mohanId,
      amount: '400.00',
      description: 'Oil & atta',
      idempotencyKey: `s08-init-mohan-${runSuffix}`,
    });
    await ledgerService.addCredit(ctxA, {
      customerId: kiranId,
      amount: '200.00',
      description: 'Milk & snacks',
      idempotencyKey: `s08-init-kiran-${runSuffix}`,
    });

    // Seed merchant payment account for Business B so we can test merchant mismatch against Business A links
    await pool.query(
      `INSERT INTO public.merchant_payment_accounts (business_id, provider, provider_account_id, kyc_status, is_active)
       VALUES ($1, 'mock', $2, 'verified', true)`,
      [businessBId, `mock_acc_b_${runSuffix}`],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('blocks demo checkout in the production app', async () => {
    const productionApp = createApp({
      env: { ...env, NODE_ENV: 'production', ALLOW_DEMO_CHECKOUT: false },
      pool,
    });
    const post = (path: string) =>
      request(productionApp)
        .post(path)
        .set('Authorization', `Bearer ${ownerAToken}`)
        .set('x-business-id', businessAId);
    const payment = await post('/api/payments/requests').send({
      customer_id: rameshId,
      idempotency_key: `production-payment-${runSuffix}`,
    });
    expect(payment.status).toBe(503);
    const billing = await post('/api/subscriptions/checkout').send({ plan_id: 'starter' });
    expect(billing.status).toBe(503);
  });

  it('claims a reminder once and keeps it sent if audit logging fails', async () => {
    const recorder = createWhatsAppRecorder();
    let entered!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const finishSend = new Promise<void>((resolve) => {
      release = resolve;
    });
    const auditFailurePool: DbPoolLike = {
      connect: pool.connect.bind(pool),
      query(sql, values) {
        if (sql.includes('INSERT INTO public.audit_logs') && values?.[2] === 'reminder.sent') {
          return Promise.reject(new Error('Simulated audit write failure'));
        }
        return pool.query(sql, values);
      },
    };
    const ledgerService = createLedgerService({ pool });
    const actor = { businessId: businessAId, actorId: ownerAId, role: 'owner' as const };
    const customer = await createCustomerService(pool).create(actor, {
      name: 'Concurrent reminder customer',
      phone: `+9198${Math.floor(10000000 + Math.random() * 89999999)}`,
    });
    await ledgerService.addCredit(actor, {
      customerId: customer.id,
      amount: '200.00',
      idempotencyKey: `concurrent-reminder-credit-${runSuffix}`,
    });
    const reminderService = createReminderService({
      pool: auditFailurePool,
      ledgerService,
      paymentService: createPaymentService({
        pool,
        ledgerService,
        paymentProvider: createMockPaymentProvider({
          apiPublicUrl: env.API_PUBLIC_URL,
          webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
        }),
        checkoutEnabled: false,
      }),
      whatsappClient: {
        ...recorder.client,
        async sendTemplate(to, template) {
          entered();
          await finishSend;
          await recorder.client.sendTemplate(to, template);
        },
      },
    });
    const reminderInput = {
      ...actor,
      customerId: customer.id,
      reminderType: 'manual' as const,
      approveImmediately: true,
    };
    const reminder = await reminderService.createReminder(reminderInput);
    const otherReminder = await reminderService.createReminder(reminderInput);
    const params = { ...actor, reminderId: reminder.id };
    const first = reminderService.sendReminderById(params);
    await Promise.race([sending, first]);
    try {
      expect((await reminderService.sendReminderById(params)).status).toBe('skipped');
      const overlapping = await reminderService.sendReminderById({
        ...params,
        reminderId: otherReminder.id,
      });
      expect(overlapping.status).toBe('skipped');
    } finally {
      release();
    }
    expect(await first).toMatchObject({ status: 'sent', reminder: { status: 'sent' } });
    expect((await reminderService.sendReminderById(params)).status).toBe('skipped');
    expect(recorder.sent).toHaveLength(1);
  });

  it('defaults auto reminders to OFF and restricts settings & merchant account writes from staff', async () => {
    const defaultRes = await request(app)
      .get('/api/reminders/settings')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);

    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body.settings.auto_reminders_enabled).toBe(false);
    expect(defaultRes.body.settings.intervals_days).toEqual([0, 2, 7]);

    const staffSettingsRes = await request(app)
      .patch('/api/reminders/settings')
      .set('Authorization', `Bearer ${staffAToken}`)
      .set('x-business-id', businessAId)
      .send({ auto_reminders_enabled: true });
    expect(staffSettingsRes.status).toBe(403);

    const staffMerchantRes = await request(app)
      .post('/api/payments/merchant-account')
      .set('Authorization', `Bearer ${staffAToken}`)
      .set('x-business-id', businessAId)
      .send({
        provider: 'mock',
        provider_account_id: `mock_acc_a_${runSuffix}`,
      });
    expect(staffMerchantRes.status).toBe(403);

    const ownerMerchantRes = await request(app)
      .post('/api/payments/merchant-account')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        provider: 'mock',
        provider_account_id: `mock_acc_a_${runSuffix}`,
        kyc_status: 'verified',
        is_active: true,
      });
    expect(ownerMerchantRes.status).toBe(201);
    expect(ownerMerchantRes.body.merchantAccount.provider_account_id).toBe(
      `mock_acc_a_${runSuffix}`,
    );
  });

  it('supports manual WhatsApp reminder confirmation flow and sends approved template with payment link', async () => {
    whatsappRecorder.sent.length = 0;

    const msg1 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerAPhoneDigits,
      messageId: `wamid.s08.rem.1.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ko reminder bhejo' } },
    });

    const hook1 = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg1.sig)
      .set('content-type', 'application/json')
      .send(msg1.rawBody);
    expect(hook1.status).toBe(200);

    await inboundProcessor?.waitForIdle();

    // Must ask confirmation showing live ₹1,000 balance BEFORE sending template
    expect(whatsappRecorder.sent).toHaveLength(1);
    expect(whatsappRecorder.sent[0]).toMatchObject({
      kind: 'buttons',
      to: `+${ownerAPhoneDigits}`,
    });
    expect(
      whatsappRecorder.sent[0]!.kind === 'buttons' && whatsappRecorder.sent[0]!.body,
    ).toContain('₹1,000');

    const msg2 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerAPhoneDigits,
      messageId: `wamid.s08.rem.2.${runSuffix}`,
      message: {
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'confirm_yes', title: 'Haan' },
        },
      },
    });

    const hook2 = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg2.sig)
      .set('content-type', 'application/json')
      .send(msg2.rawBody);
    expect(hook2.status).toBe(200);

    await inboundProcessor?.waitForIdle();

    const templateMsg = whatsappRecorder.sent.find((m) => m.kind === 'template');
    expect(templateMsg).toBeDefined();
    expect(templateMsg).toMatchObject({
      kind: 'template',
      to: rameshPhone,
      template: {
        name: 'khata_payment_reminder_v1',
        languageCode: 'hi',
      },
    });

    const reqRes = await request(app)
      .get(`/api/payments/requests?customer_id=${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(reqRes.status).toBe(200);
    expect(reqRes.body.paymentRequests).toHaveLength(1);
    expect(reqRes.body.paymentRequests[0].amount_requested).toBe('1000.00');
    expect(reqRes.body.paymentRequests[0].payment_url).toContain('/pay/mock/');
    rameshLinkId = reqRes.body.paymentRequests[0].provider_link_id;
  });

  it('rejects bad payment webhook signatures and logs flagged attempt without touching ledger', async () => {
    const payload = {
      provider_event_id: `evt_badsig_${runSuffix}`,
      event_type: 'payment.captured',
      provider_link_id: rameshLinkId,
      provider_payment_id: `pay_badsig_${runSuffix}`,
      provider_account_id: `mock_acc_a_${runSuffix}`,
      amount: '400.00',
      currency: 'INR',
    };

    const res = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', 'sha256=deadbeefinvalid')
      .set('content-type', 'application/json')
      .send(JSON.stringify(payload));

    expect(res.status).toBe(401);

    const logCheck = await pool.query<{
      signature_valid: boolean;
      processing_status: string;
      mismatch_reason: string;
    }>(
      `SELECT signature_valid, processing_status, mismatch_reason
       FROM public.provider_webhook_events
       WHERE provider = 'mock' AND signature_valid = false
       ORDER BY created_at DESC
       LIMIT 1`,
    );
    expect(logCheck.rows[0]).toEqual({
      signature_valid: false,
      processing_status: 'flagged',
      mismatch_reason: 'INVALID_SIGNATURE',
    });

    const balRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(balRes.body.current_balance).toBe('1000.00');
  });

  it('flags merchant mismatch and amount mismatch with zero ledger entries', async () => {
    // 1. Merchant mismatch
    const merchantMismatchPayload = {
      provider_event_id: `evt_merch_mismatch_${runSuffix}`,
      event_type: 'payment.captured',
      provider_link_id: rameshLinkId,
      provider_payment_id: `pay_merch_mismatch_${runSuffix}`,
      provider_account_id: `mock_acc_b_${runSuffix}`,
      amount: '300.00',
      currency: 'INR',
    };
    const signedMerch = signPaymentBody(merchantMismatchPayload);
    const resMerch = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signedMerch.sig)
      .set('content-type', 'application/json')
      .send(signedMerch.rawBody);

    expect(resMerch.status).toBe(200);
    expect(resMerch.body).toEqual({ status: 'flagged', reason: 'MERCHANT_MISMATCH' });

    // 2. Amount mismatch (exceeds ₹1,000 requested)
    const amountMismatchPayload = {
      provider_event_id: `evt_amt_mismatch_${runSuffix}`,
      event_type: 'payment.captured',
      provider_link_id: rameshLinkId,
      provider_payment_id: `pay_amt_mismatch_${runSuffix}`,
      provider_account_id: `mock_acc_a_${runSuffix}`,
      amount: '1500.00',
      currency: 'INR',
    };
    const signedAmt = signPaymentBody(amountMismatchPayload);
    const resAmt = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signedAmt.sig)
      .set('content-type', 'application/json')
      .send(signedAmt.rawBody);

    expect(resAmt.status).toBe(200);
    expect(resAmt.body).toEqual({ status: 'flagged', reason: 'AMOUNT_MISMATCH' });

    // Zero payments or ledger changes for Ramesh
    const pays = await pool.query(
      `SELECT id FROM public.payments WHERE business_id = $1 AND customer_id = $2`,
      [businessAId, rameshId],
    );
    expect(pays.rows).toHaveLength(0);

    const balRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(balRes.body.current_balance).toBe('1000.00');
  });

  it('records partial payment idempotently on duplicate webhooks and sets PARTIALLY_PAID', async () => {
    partialPaymentId = `pay_partial_${runSuffix}`;
    const payload = {
      provider_event_id: `evt_partial_${runSuffix}`,
      event_type: 'payment.captured',
      provider_link_id: rameshLinkId,
      provider_payment_id: partialPaymentId,
      provider_account_id: `mock_acc_a_${runSuffix}`,
      amount: '400.00',
      currency: 'INR',
    };
    const signed = signPaymentBody(payload);

    const first = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signed.sig)
      .set('content-type', 'application/json')
      .send(signed.rawBody);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('processed');

    // Duplicate delivery with same provider_event_id
    const second = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signed.sig)
      .set('content-type', 'application/json')
      .send(signed.rawBody);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('duplicate');

    const prRes = await request(app)
      .get(`/api/payments/requests?customer_id=${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(prRes.body.paymentRequests[0].status).toBe('PARTIALLY_PAID');
    expect(prRes.body.paymentRequests[0].amount_paid).toBe('400.00');

    const balRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(balRes.body.current_balance).toBe('600.00');

    const ledgerCount = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM public.ledger_entries
       WHERE business_id = $1
         AND customer_id = $2
         AND entry_type = 'PAYMENT'`,
      [businessAId, rameshId],
    );
    expect(ledgerCount.rows[0]?.cnt).toBe('1');
  });

  it('settles full balance on remaining payment, cancels pending reminders, and tracks settlement separately', async () => {
    // Queue a pending future reminder (+26h, beyond 24h dedup window) for Ramesh while ₹600 is due
    const schedRes = await request(app)
      .post('/api/reminders')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        customer_id: rameshId,
        reminder_type: 'manual',
        scheduled_at: new Date(Date.now() + 26 * 3600_000).toISOString(),
      });
    expect(schedRes.status).toBe(201);
    const pendingRemId = schedRes.body.reminder.id as string;

    // Pay remaining ₹600 via payment webhook
    const fullPayload = {
      provider_event_id: `evt_full_${runSuffix}`,
      event_type: 'payment.captured',
      provider_link_id: rameshLinkId,
      provider_payment_id: `pay_full_${runSuffix}`,
      provider_account_id: `mock_acc_a_${runSuffix}`,
      amount: '600.00',
      currency: 'INR',
    };
    const signedFull = signPaymentBody(fullPayload);
    const fullRes = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signedFull.sig)
      .set('content-type', 'application/json')
      .send(signedFull.rawBody);
    expect(fullRes.status).toBe(200);
    expect(fullRes.body.status).toBe('processed');

    // Request should now be PAID & balance 0.00
    const prRes = await request(app)
      .get(`/api/payments/requests?customer_id=${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(prRes.body.paymentRequests[0].status).toBe('PAID');
    expect(prRes.body.paymentRequests[0].amount_paid).toBe('1000.00');

    const balRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId);
    expect(balRes.body.current_balance).toBe('0.00');

    // Pending reminder must be cancelled
    const remCheck = await pool.query<{ status: string; cancelled_reason: string | null }>(
      `SELECT status, cancelled_reason FROM public.reminders WHERE id = $1`,
      [pendingRemId],
    );
    expect(remCheck.rows[0]).toEqual({
      status: 'cancelled',
      cancelled_reason: 'payment_received',
    });

    // Separate settlement webhook updates settlement_status without creating extra ledger rows
    const settlementPayload = {
      provider_event_id: `evt_settle_${runSuffix}`,
      event_type: 'settlement.processed',
      provider_link_id: rameshLinkId,
      provider_payment_id: partialPaymentId,
      provider_account_id: `mock_acc_a_${runSuffix}`,
      settlement_id: `setl_${runSuffix}`,
    };
    const signedSettle = signPaymentBody(settlementPayload);
    const settleRes = await request(app)
      .post('/api/webhooks/payments/mock')
      .set('x-payment-signature', signedSettle.sig)
      .set('content-type', 'application/json')
      .send(signedSettle.rawBody);
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.status).toBe('processed');

    const payRow = await pool.query<{
      settlement_status: string;
      settlement_id: string | null;
      settled_at: string | null;
    }>(
      `SELECT settlement_status, settlement_id, settled_at::text AS settled_at
       FROM public.payments
       WHERE provider = 'mock' AND provider_payment_id = $1`,
      [partialPaymentId],
    );
    expect(payRow.rows[0]?.settlement_status).toBe('SETTLED');
    expect(payRow.rows[0]?.settlement_id).toBe(`setl_${runSuffix}`);
    expect(payRow.rows[0]?.settled_at).not.toBeNull();

    const ledgerRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM public.ledger_entries
       WHERE business_id = $1 AND customer_id = $2 AND entry_type = 'PAYMENT'`,
      [businessAId, rameshId],
    );
    expect(ledgerRes.rows[0]?.cnt).toBe('2');
  });

  it('respects customer STOP / "band karo" opt-out immediately and blocks reminders', async () => {
    whatsappRecorder.sent.length = 0;

    // Suresh (not a business owner) replies "band karo"
    const sureshDigits = sureshPhone.replace(/\D/g, '');
    const stopMsg = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: sureshDigits,
      messageId: `wamid.s08.stop.suresh.${runSuffix}`,
      message: { type: 'text', text: { body: 'band karo' } },
    });

    const hookStop = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', stopMsg.sig)
      .set('content-type', 'application/json')
      .send(stopMsg.rawBody);
    expect(hookStop.status).toBe(200);
    await inboundProcessor?.waitForIdle();

    // Must reply with opt-out confirmation (NOT shopkeeper onboarding)
    expect(whatsappRecorder.sent).toHaveLength(1);
    expect(whatsappRecorder.sent[0]).toMatchObject({
      kind: 'text',
      to: sureshPhone,
    });
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      'opt-out',
    );

    // Mohan sends "STOP"
    const mohanDigits = mohanPhone.replace(/\D/g, '');
    const stopMohan = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: mohanDigits,
      messageId: `wamid.s08.stop.mohan.${runSuffix}`,
      message: { type: 'text', text: { body: 'STOP' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', stopMohan.sig)
      .set('content-type', 'application/json')
      .send(stopMohan.rawBody);
    await inboundProcessor?.waitForIdle();

    // Manual reminder attempt for Suresh via API must reject (opted out)
    const manualApiRes = await request(app)
      .post('/api/reminders')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({ customer_id: sureshId, reminder_type: 'manual' });
    expect(manualApiRes.status).toBe(400);
    expect(manualApiRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(manualApiRes.body.error.message).toContain('customer_opted_out');

    // Manual reminder attempt via WhatsApp for Suresh must never send template
    whatsappRecorder.sent.length = 0;
    const ownerAsk = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: ownerAPhoneDigits,
      messageId: `wamid.s08.ask.suresh.${runSuffix}`,
      message: { type: 'text', text: { body: 'Suresh ko reminder bhejo' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', ownerAsk.sig)
      .set('content-type', 'application/json')
      .send(ownerAsk.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent.some((m) => m.to === sureshPhone)).toBe(false);
    expect(whatsappRecorder.sent[0]).toMatchObject({ kind: 'text', to: `+${ownerAPhoneDigits}` });
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      'opt-out',
    );
  });

  it('enforces internal token on /api/internal/reminders/run, runs auto reminders only when enabled, and re-checks live balance before sending', async () => {
    // Seed credit for Deepak (eligible, opted-in) today
    const ledgerService = createLedgerService({ pool });
    await ledgerService.addCredit(
      { businessId: businessAId, actorId: ownerAId, role: 'owner' },
      {
        customerId: deepakId,
        amount: '350.00',
        description: 'Rice sack',
        idempotencyKey: `s08-deepak-credit-${runSuffix}`,
      },
    );

    // 1. Missing or invalid internal token rejected
    const noTokenRes = await request(app).post('/api/internal/reminders/run');
    expect(noTokenRes.status).toBe(401);

    const badTokenRes = await request(app)
      .post('/api/internal/reminders/run')
      .set('Authorization', 'Bearer wrong-token');
    expect(badTokenRes.status).toBe(403);

    // 2. Schedule a pending reminder for Kiran right now (already due), then pay Kiran's balance via Ledger
    // BEFORE internal runner executes — runner must re-check live balance and cancel instead of sending!
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const kiranRemRes = await request(app)
      .post('/api/reminders')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        customer_id: kiranId,
        reminder_type: 'manual',
        scheduled_at: pastIso,
      });
    expect(kiranRemRes.status).toBe(201);
    const kiranReminderId = kiranRemRes.body.reminder.id as string;

    // Directly clear Kiran's balance via credit reversal/adjustment without cancelling reminder artificially
    // (or via PAYMENT; both guarantee Kiran never gets reminded at ₹0 balance)
    await ledgerService.adjust(
      { businessId: businessAId, actorId: ownerAId, role: 'owner' },
      {
        customerId: kiranId,
        amount: '-200.00',
        reason: 'Settled offline',
        idempotencyKey: `s08-kiran-settle-${runSuffix}`,
      },
    );

    // 3. With auto_reminders_enabled = false, auto reminders are NOT sent for Deepak, and Kiran's pending reminder cancels
    whatsappRecorder.sent.length = 0;
    const runOffRes = await request(app)
      .post('/api/internal/reminders/run')
      .set('Authorization', `Bearer ${env.INTERNAL_REMINDERS_TOKEN}`);
    expect(runOffRes.status).toBe(200);
    expect(whatsappRecorder.sent.some((m) => m.to === deepakPhone)).toBe(false);
    expect(whatsappRecorder.sent.some((m) => m.to === kiranPhone)).toBe(false);

    const kiranRemStatus = await pool.query<{ status: string; cancelled_reason: string | null }>(
      `SELECT status, cancelled_reason FROM public.reminders WHERE id = $1`,
      [kiranReminderId],
    );
    expect(kiranRemStatus.rows[0]).toEqual({
      status: 'cancelled',
      cancelled_reason: 'balance_cleared',
    });

    // 4. Enable auto reminders -> Deepak gets template with payment link; opted-out Suresh/Mohan & settled Ramesh/Kiran do NOT
    const enableRes = await request(app)
      .patch('/api/reminders/settings')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        auto_reminders_enabled: true,
        intervals_days: [0, 2, 7],
        dedup_window_hours: 24,
      });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.settings.auto_reminders_enabled).toBe(true);

    whatsappRecorder.sent.length = 0;
    const runOnRes = await request(app)
      .post('/api/internal/reminders/run')
      .set('Authorization', `Bearer ${env.INTERNAL_REMINDERS_TOKEN}`);
    expect(runOnRes.status).toBe(200);
    expect(runOnRes.body.sent).toBeGreaterThanOrEqual(1);

    const deepakTemplates = whatsappRecorder.sent.filter(
      (m) => m.kind === 'template' && m.to === deepakPhone,
    );
    expect(deepakTemplates).toHaveLength(1);
    expect(whatsappRecorder.sent.some((m) => m.to === sureshPhone)).toBe(false);
    expect(whatsappRecorder.sent.some((m) => m.to === mohanPhone)).toBe(false);
    expect(whatsappRecorder.sent.some((m) => m.to === rameshPhone)).toBe(false);
    expect(whatsappRecorder.sent.some((m) => m.to === kiranPhone)).toBe(false);

    // 5. Re-running inside dedup_window_hours sends 0 duplicate reminders to Deepak
    whatsappRecorder.sent.length = 0;
    const runDupRes = await request(app)
      .post('/api/internal/reminders/run')
      .set('Authorization', `Bearer ${env.INTERNAL_REMINDERS_TOKEN}`);
    expect(runDupRes.status).toBe(200);
    expect(whatsappRecorder.sent.some((m) => m.to === deepakPhone)).toBe(false);

    // 6. Trial businesses are allowed reminders; suspended businesses are blocked
    await ledgerService.addCredit(
      { businessId: businessAId, actorId: ownerAId, role: 'owner' },
      {
        customerId: kiranId,
        amount: '150.00',
        description: 'Trial reminder check',
        idempotencyKey: `s08-kiran-trial-${runSuffix}`,
      },
    );
    await pool.query(`UPDATE public.businesses SET status = 'trial' WHERE id = $1`, [businessAId]);
    const trialReminderRes = await request(app)
      .post('/api/reminders')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        customer_id: kiranId,
        reminder_type: 'manual',
      });
    expect(trialReminderRes.status).toBe(201);
    expect(trialReminderRes.body.dispatch.sent).toBe(true);

    await pool.query(`UPDATE public.businesses SET status = 'suspended' WHERE id = $1`, [
      businessAId,
    ]);
    const suspendedReminderRes = await request(app)
      .post('/api/reminders')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .set('x-business-id', businessAId)
      .send({
        customer_id: deepakId,
        reminder_type: 'manual',
      });
    expect(suspendedReminderRes.status).toBe(403);
    await pool.query(`UPDATE public.businesses SET status = 'active' WHERE id = $1`, [businessAId]);
  });
});
