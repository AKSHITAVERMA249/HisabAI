import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import request from 'supertest';
import { extractText } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntentResult } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import { createCustomerService } from '../modules/khata/customerService.js';
import { transitionOnboarding } from '../modules/onboarding/stateMachine.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type { WhatsAppButton, WhatsAppClient } from '../modules/whatsapp/whatsappClient.js';
import type { createInboundWhatsAppProcessor } from '../modules/whatsapp/inboundProcessor.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Dairy-Password-2026!';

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

function createDairyAIStub(): AIProvider {
  return {
    async extractIntent(input): Promise<IntentResult> {
      const msg = input.message.toLowerCase();
      if (msg.includes('doodh summary') || msg.includes('kitna doodh')) {
        return {
          intent: 'get_milk_summary',
          date: '2026-12-12',
          confidence: 0.95,
        };
      }
      if (msg.includes('suresh') && msg.includes('mohan') && msg.includes('doodh')) {
        return {
          intent: 'add_milk_record',
          entries: [
            {
              customer_name: 'Suresh',
              quantity_litres: 10,
              session: 'morning',
              record_date: '2026-12-12',
            },
            {
              customer_name: 'Mohan',
              quantity_litres: 5,
              session: 'evening',
              record_date: '2026-12-12',
            },
          ],
          confidence: 0.96,
          requires_confirmation: true,
        };
      }
      if (msg.includes('ramesh') && msg.includes('doodh')) {
        return {
          intent: 'add_milk_record',
          customer_name: 'Ramesh',
          quantity_litres: 10,
          session: 'morning',
          record_date: '2026-12-10',
          confidence: 0.95,
          requires_confirmation: true,
        };
      }
      return { intent: 'unknown', confidence: 0.5 };
    },
    async transcribe() {
      return 'Ramesh ka subah 10 litre doodh likh do';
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
        id: 'waba-dairy',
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

describe('SPEC 09 Dairy module integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let app: ReturnType<typeof createApp>;
  let whatsappRecorder: ReturnType<typeof createWhatsAppRecorder>;
  let inboundProcessor: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

  let dairyOwnerToken: string;
  let dairyStaffToken: string;
  let shopOwnerToken: string;

  let dairyOwnerId: string;
  let dairyStaffId: string;
  let dairyOwnerPhoneDigits: string;
  let shopOwnerPhoneDigits: string;

  let dairyBizId: string;
  let shopBizId: string;

  let rameshId: string;
  let sureshId: string;
  let mohanId: string;

  const runSuffix = crypto.randomBytes(4).toString('hex');

  async function createSignedUser(email: string, phoneE164: string) {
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
      RATE_LIMIT_MAX_REQUESTS: '1000',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
    whatsappRecorder = createWhatsAppRecorder();

    app = createApp({
      env,
      pool,
      whatsappClient: whatsappRecorder.client,
      aiProvider: createDairyAIStub(),
      onWebhookProcessorReady(proc) {
        inboundProcessor = proc;
      },
    });

    const baseNum = BigInt(`9196${Math.floor(10000000 + Math.random() * 80000000)}`);
    dairyOwnerPhoneDigits = baseNum.toString();
    const dairyOwnerPhone = `+${dairyOwnerPhoneDigits}`;
    const dairyStaffPhone = `+${(baseNum + 1n).toString()}`;
    shopOwnerPhoneDigits = (baseNum + 2n).toString();
    const shopOwnerPhone = `+${shopOwnerPhoneDigits}`;

    const dairyOwner = await createSignedUser(
      `dairy-owner-${runSuffix}@hisabai.test`,
      dairyOwnerPhone,
    );
    const dairyStaff = await createSignedUser(
      `dairy-staff-${runSuffix}@hisabai.test`,
      dairyStaffPhone,
    );
    const shopOwner = await createSignedUser(
      `shop-owner-${runSuffix}@hisabai.test`,
      shopOwnerPhone,
    );

    dairyOwnerId = dairyOwner.id;
    dairyOwnerToken = dairyOwner.token;
    dairyStaffId = dairyStaff.id;
    dairyStaffToken = dairyStaff.token;
    shopOwnerToken = shopOwner.token;

    dairyBizId = crypto.randomUUID();
    shopBizId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Dairy Owner', 'hinglish'),
         ($3, $4, 'Dairy Staff', 'hinglish'),
         ($5, $6, 'Kirana Owner', 'hinglish')`,
      [dairyOwnerId, dairyOwnerPhone, dairyStaffId, dairyStaffPhone, shopOwner.id, shopOwnerPhone],
    );

    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Gopal Dairy Farm', 'dairy', 'active'),
         ($2, 'Sharma Kirana', 'shopkeeper', 'active')`,
      [dairyBizId, shopBizId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'staff', 'active'),
         ($4, $5, 'owner', 'active')`,
      [dairyBizId, dairyOwnerId, dairyStaffId, shopBizId, shopOwner.id],
    );

    const customerService = createCustomerService(pool);
    const ctxDairy = { businessId: dairyBizId, actorId: dairyOwnerId, role: 'owner' as const };
    const ramesh = await customerService.create(ctxDairy, { name: 'Ramesh' });
    const suresh = await customerService.create(ctxDairy, { name: 'Suresh' });
    const mohan = await customerService.create(ctxDairy, { name: 'Mohan' });

    rameshId = ramesh.id;
    sureshId = suresh.id;
    mohanId = mohan.id;

    // Seed Ramesh in Kirana too so WhatsApp shopkeeper guard test finds customer match cleanly
    await customerService.create(
      { businessId: shopBizId, actorId: shopOwner.id, role: 'owner' },
      { name: 'Ramesh' },
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('blocks shopkeeper businesses from all /api/dairy/* endpoints with 403 and blocks WhatsApp dairy intents', async () => {
    const getRecordsRes = await request(app)
      .get('/api/dairy/records')
      .set('Authorization', `Bearer ${shopOwnerToken}`)
      .set('x-business-id', shopBizId);
    expect(getRecordsRes.status).toBe(403);

    const postRateRes = await request(app)
      .post('/api/dairy/rates')
      .set('Authorization', `Bearer ${shopOwnerToken}`)
      .set('x-business-id', shopBizId)
      .send({ rate: '60.00', effective_from: '2026-12-01' });
    expect(postRateRes.status).toBe(403);

    const postSettlementRes = await request(app)
      .post('/api/dairy/settlements')
      .set('Authorization', `Bearer ${shopOwnerToken}`)
      .set('x-business-id', shopBizId)
      .send({
        customer_id: rameshId,
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        idempotency_key: `shop-block-${runSuffix}`,
      });
    expect(postSettlementRes.status).toBe(403);

    whatsappRecorder.sent.length = 0;
    const msg = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: shopOwnerPhoneDigits,
      messageId: `wamid.s09.shop.block.${runSuffix}`,
      message: { type: 'text', text: { body: 'Ramesh ka subah 10 litre doodh likh do' } },
    });
    const hookRes = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg.sig)
      .set('content-type', 'application/json')
      .send(msg.rawBody);
    expect(hookRes.status).toBe(200);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent[0]).toMatchObject({
      kind: 'text',
      to: `+${shopOwnerPhoneDigits}`,
    });
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      'Dairy',
    );
  });

  it('routes Dairy onboarding to milk-first prompt while keeping Kirana onboarding unchanged', () => {
    const dairyRes = transitionOnboarding(
      {
        state: 'ASK_BUSINESS_TYPE',
        collected: { shop_name: 'Nanda Dairy' },
        expiresAt: new Date('2026-12-15T10:00:00Z'),
      },
      { phone_e164: '+919800001111', kind: 'button', value: 'dairy' },
      new Date('2026-12-14T10:00:00Z'),
    );
    expect(dairyRes.nextState).toBe('ASK_FIRST_ENTRY');
    expect(dairyRes.reply.body).toContain('doodh');
    expect(dairyRes.reply.body).toContain('10 litre');

    const kiranaRes = transitionOnboarding(
      {
        state: 'ASK_BUSINESS_TYPE',
        collected: { shop_name: 'Nanda Kirana' },
        expiresAt: new Date('2026-12-15T10:00:00Z'),
      },
      { phone_e164: '+919800001111', kind: 'button', value: 'shopkeeper' },
      new Date('2026-12-14T10:00:00Z'),
    );
    expect(kiranaRes.reply.body).toContain('udhaar');
  });

  it('computes 10 L x ₹60 = ₹600, applies mid-month rate changes only from effective_from, supports optional fat/SNF chart, and enforces session uniqueness toggle', async () => {
    // Staff cannot configure rates
    const staffRateRes = await request(app)
      .post('/api/dairy/rates')
      .set('Authorization', `Bearer ${dairyStaffToken}`)
      .set('x-business-id', dairyBizId)
      .send({ rate: '50.00', effective_from: '2026-12-01' });
    expect(staffRateRes.status).toBe(403);

    // Owner sets initial ₹50 effective Dec 1, then ₹60 effective Dec 10, plus future ₹70 effective Dec 20
    const r1 = await request(app)
      .post('/api/dairy/rates')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({ rate: '50.00', effective_from: '2026-12-01' });
    expect(r1.status).toBe(201);

    const r2 = await request(app)
      .post('/api/dairy/rates')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({ rate: '60.00', effective_from: '2026-12-10' });
    expect(r2.status).toBe(201);

    await request(app)
      .post('/api/dairy/rates')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({ rate: '70.00', effective_from: '2026-12-20' });

    // Fat/SNF chart tier for high fat >= 5.0 -> ₹72/L effective Dec 10
    const chartRes = await request(app)
      .post('/api/dairy/rate-chart')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        min_fat: '5.00',
        max_fat: '7.00',
        min_snf: '0.00',
        max_snf: '99.99',
        rate: '72.00',
        effective_from: '2026-12-10',
      });
    expect(chartRes.status).toBe(201);

    // 1. Pre-rate-change date (Dec 5): 5 L x ₹50 = ₹250
    const recPreChange = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        record_date: '2026-12-05',
        session: 'morning',
        quantity_litres: 5,
        idempotency_key: `rec-pre-${runSuffix}`,
      });
    expect(recPreChange.status).toBe(201);
    expect(recPreChange.body.record.rate).toBe('50.00');
    expect(recPreChange.body.record.total_amount).toBe('250.00');

    // 2. Post-rate-change date (Dec 10): 10 L x ₹60 = ₹600
    const recDec10 = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        record_date: '2026-12-10',
        session: 'morning',
        quantity_litres: 10,
        idempotency_key: `rec-dec10-${runSuffix}`,
      });
    expect(recDec10.status).toBe(201);
    expect(recDec10.body.record.rate).toBe('60.00');
    expect(recDec10.body.record.total_amount).toBe('600.00');

    // 3. Duplicate same session & date with different idempotency_key fails (409) when multi-entry is OFF
    const dupSessionRes = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        record_date: '2026-12-10',
        session: 'morning',
        quantity_litres: 2,
        idempotency_key: `rec-dup-sess-${runSuffix}`,
      });
    expect(dupSessionRes.status).toBe(409);

    // 4. Fat/SNF chart lookup on Dec 10 evening: 4 L x ₹72 = ₹288
    const fatChartEntry = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        record_date: '2026-12-10',
        session: 'evening',
        quantity_litres: 4,
        fat: '5.50',
        snf: '8.40',
        idempotency_key: `rec-fat-${runSuffix}`,
      });
    expect(fatChartEntry.status).toBe(201);
    expect(fatChartEntry.body.record.rate).toBe('72.00');
    expect(fatChartEntry.body.record.total_amount).toBe('288.00');

    // 5. Enable allow_multiple_entries_per_session for Suresh -> multiple entries allowed in same session
    const settingsRes = await request(app)
      .patch('/api/dairy/settings')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({ allow_multiple_entries_per_session: true });
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.settings.allow_multiple_entries_per_session).toBe(true);

    const suresh1 = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: sureshId,
        record_date: '2026-12-10',
        session: 'morning',
        quantity_litres: 3,
        idempotency_key: `suresh-m1-${runSuffix}`,
      });
    const suresh2 = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: sureshId,
        record_date: '2026-12-10',
        session: 'morning',
        quantity_litres: 2,
        idempotency_key: `suresh-m2-${runSuffix}`,
      });
    expect(suresh1.status).toBe(201);
    expect(suresh2.status).toBe(201);

    // Reset multi-entry back to false
    await request(app)
      .patch('/api/dairy/settings')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({ allow_multiple_entries_per_session: false });
  });

  it('keeps milk records independent of ledger until settlement, generates settlement & PDF once, and reverses cleanly via ledgerService', async () => {
    // Milk records alone must NOT have touched Ramesh's khata ledger balance yet
    const preBalRes = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(preBalRes.body.current_balance).toBe('0.00');

    // Seed the append-only advance at a fixed date inside the settlement period.
    await pool.query(
      `WITH advance AS (
         INSERT INTO public.transactions
           (business_id, customer_id, transaction_type, amount, created_by, idempotency_key, created_at)
         VALUES ($1, $2, 'CREDIT', 200, $3, $4, '2026-12-10T10:00:00Z')
         RETURNING id, created_at
       )
       INSERT INTO public.ledger_entries
         (business_id, customer_id, transaction_id, entry_type, amount, created_at)
       SELECT $1, $2, id, 'CREDIT', 200, created_at FROM advance`,
      [dairyBizId, rameshId, dairyOwnerId, `ramesh-adv-${runSuffix}`],
    );

    // Sum of Ramesh milk records in Dec 1..15: 250.00 + 600.00 + 288.00 = 1138.00
    // Net payable = 1138.00 - 200.00 (advance) - 38.00 (deductions) = 900.00
    const settleRes = await request(app)
      .post('/api/dairy/settlements')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        period_start: '2026-12-01',
        period_end: '2026-12-15',
        deductions: '38.00',
        idempotency_key: `settle-ramesh-1-${runSuffix}`,
      });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.settlement.total_milk_amount).toBe('1138.00');
    expect(settleRes.body.settlement.advances).toBe('200.00');
    expect(settleRes.body.settlement.deductions).toBe('38.00');
    expect(settleRes.body.settlement.net_payable).toBe('900.00');
    expect(settleRes.body.settlement.status).toBe('generated');
    const settlementId = settleRes.body.settlement.id as string;

    // Duplicate generation for the same customer & period must be rejected (409)
    const dupSettleRes = await request(app)
      .post('/api/dairy/settlements')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        period_start: '2026-12-01',
        period_end: '2026-12-15',
        deductions: '0.00',
        idempotency_key: `settle-ramesh-dup-${runSuffix}`,
      });
    expect(dupSettleRes.status).toBe(409);

    const overlapRes = await request(app)
      .post('/api/dairy/settlements')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        period_start: '2026-12-10',
        period_end: '2026-12-20',
        deductions: '0.00',
        idempotency_key: `settle-ramesh-overlap-${runSuffix}`,
      });
    expect(overlapRes.status).toBe(409);

    // Ledger balance must now equal +200 - 1138 + 38 = -900.00 (business owes Ramesh ₹900)
    const afterSettleBal = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(afterSettleBal.body.current_balance).toBe('-900.00');

    // PDF download succeeds cleanly
    const pdfRes = await request(app)
      .get(`/api/dairy/settlements/${settlementId}/pdf`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect((pdfRes.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const lateRecord = await request(app)
      .post('/api/dairy/records')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        customer_id: rameshId,
        record_date: '2026-12-14',
        session: 'evening',
        quantity_litres: '2.00',
        idempotency_key: `milk-late-settlement-${runSuffix}`,
      });
    expect(lateRecord.status).toBe(201);

    const reissued = await request(app)
      .get(`/api/dairy/settlements/${settlementId}/pdf`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(reissued.status).toBe(200);
    const extract = (body: Buffer) => extractText(new Uint8Array(body), { mergePages: true });
    const originalText = (await extract(pdfRes.body)).text;
    expect(originalText).toContain('2026-12-10');
    expect((await extract(reissued.body)).text).toBe(originalText);

    // Reversal reverses settlement ledger transactions cleanly and returns balance to +200.00
    const revRes = await request(app)
      .post(`/api/dairy/settlements/${settlementId}/reverse`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId)
      .send({
        reason: 'Adjust deductions',
        idempotency_key: `rev-ramesh-1-${runSuffix}`,
      });
    expect(revRes.status).toBe(200);
    expect(revRes.body.settlement.status).toBe('reversed');

    const afterRevBal = await request(app)
      .get(`/api/ledger/${rameshId}`)
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(afterRevBal.body.current_balance).toBe('200.00');
  });

  it('handles WhatsApp multi-customer add_milk_record with confirmation, duplicate webhook idempotency, and get_milk_summary', async () => {
    whatsappRecorder.sent.length = 0;

    // 1. Multi-customer WhatsApp prompt
    const msg1 = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: dairyOwnerPhoneDigits,
      messageId: `wamid.s09.milk.1.${runSuffix}`,
      message: {
        type: 'text',
        text: { body: 'Suresh ka subah 10 litre aur Mohan ka shaam 5 litre doodh likh do' },
      },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', msg1.sig)
      .set('content-type', 'application/json')
      .send(msg1.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent[0]).toMatchObject({
      kind: 'buttons',
      to: `+${dairyOwnerPhoneDigits}`,
    });
    const confirmBody =
      whatsappRecorder.sent[0]!.kind === 'buttons' ? whatsappRecorder.sent[0]!.body : '';
    expect(confirmBody).toContain('Suresh');
    expect(confirmBody).toContain('Mohan');
    expect(confirmBody).toContain('₹600');
    expect(confirmBody).toContain('₹300');

    // 2. Deliver identical [Haan] confirmation webhook TWICE -> must create 1 record for Suresh and 1 for Mohan
    whatsappRecorder.sent.length = 0;
    const confirmMsg = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: dairyOwnerPhoneDigits,
      messageId: `wamid.s09.milk.confirm.${runSuffix}`,
      message: {
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'confirm_yes', title: 'Haan' },
        },
      },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', confirmMsg.sig)
      .set('content-type', 'application/json')
      .send(confirmMsg.rawBody);
    await inboundProcessor?.waitForIdle();

    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', confirmMsg.sig)
      .set('content-type', 'application/json')
      .send(confirmMsg.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent).toHaveLength(1);
    const dec12Res = await request(app)
      .get('/api/dairy/records?date=2026-12-12')
      .set('Authorization', `Bearer ${dairyOwnerToken}`)
      .set('x-business-id', dairyBizId);
    expect(dec12Res.status).toBe(200);
    expect(dec12Res.body.records).toHaveLength(2);
    const mohanRec = dec12Res.body.records.find(
      (r: { customer_id: string }) => r.customer_id === mohanId,
    );
    expect(mohanRec.quantity_litres).toBe('5.00');
    expect(mohanRec.total_amount).toBe('300.00');

    // 3. WhatsApp milk summary
    whatsappRecorder.sent.length = 0;
    const sumMsg = buildSignedWhatsAppWebhook({
      appSecret: env.WHATSAPP_APP_SECRET,
      fromDigits: dairyOwnerPhoneDigits,
      messageId: `wamid.s09.milk.sum.${runSuffix}`,
      message: { type: 'text', text: { body: 'aaj kitna doodh hua' } },
    });
    await request(app)
      .post('/api/webhooks/whatsapp')
      .set('x-hub-signature-256', sumMsg.sig)
      .set('content-type', 'application/json')
      .send(sumMsg.rawBody);
    await inboundProcessor?.waitForIdle();

    expect(whatsappRecorder.sent[0]).toMatchObject({
      kind: 'text',
      to: `+${dairyOwnerPhoneDigits}`,
    });
    expect(whatsappRecorder.sent[0]!.kind === 'text' && whatsappRecorder.sent[0]!.body).toContain(
      '15.00 L',
    );
  });
});
