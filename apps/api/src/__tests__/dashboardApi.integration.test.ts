import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { extractText } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { checkDbConnection, createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import type { WhatsAppMediaClient } from '../modules/whatsapp/mediaClient.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type { WhatsAppClient } from '../modules/whatsapp/whatsappClient.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Dashboard-Test-2026!';

async function createAuthUserAndToken(
  env: ApiEnv,
  supabaseAdmin: SupabaseClient,
  opts: { email: string; phone?: string },
): Promise<{ id: string; accessToken: string }> {
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email: opts.email,
    phone: opts.phone,
    password: TEST_PASSWORD,
    email_confirm: true,
    phone_confirm: Boolean(opts.phone),
  });
  if (createError || !created.user) {
    throw new Error(`Failed creating test user: ${createError?.message ?? 'unknown'}`);
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  const { data: signedIn, error: signInError } = await client.auth.signInWithPassword({
    email: opts.email,
    password: TEST_PASSWORD,
  });
  if (signInError || !signedIn.session) {
    throw new Error(`Failed signing in test user: ${signInError?.message ?? 'unknown'}`);
  }

  return { id: created.user.id, accessToken: signedIn.session.access_token };
}

function createNoopWhatsAppClient(): WhatsAppClient {
  return {
    async sendText() {},
    async sendButtons() {},
    async sendList() {},
    async sendTemplate() {},
  };
}

function createDeterministicAIProvider(): AIProvider {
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
      return {
        intent: 'unknown',
        confidence: 0.2,
        missing_fields: [],
      };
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

function buildWaPayload(phoneDigits: string, messageId: string, message: Record<string, unknown>) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-dash-test',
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
                  ...message,
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

describe('SPEC 06 Business Dashboard API & PDF integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let app: Express;
  let processorRef: { waitForIdle(): Promise<void> } | undefined;

  let ownerA: { id: string; accessToken: string };
  let staffA: { id: string; accessToken: string };
  let ownerB: { id: string; accessToken: string };

  let bizAId: string;
  let bizBId: string;
  let ownerAPhoneDigits: string;
  let ownerAPhoneE164: string;
  let staffAPhoneE164: string;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '1000',
    });

    pool = createDbPool(env);
    const supabaseAdmin = createSupabaseAdminClient(env);
    app = createApp({
      env,
      pool,
      checkDb: () => checkDbConnection(pool),
      whatsappClient: createNoopWhatsAppClient(),
      aiProvider: createDeterministicAIProvider(),
      mediaClient: createNoopMediaClient(),
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    const suffix = crypto.randomBytes(4).toString('hex');
    const randDigits = String(Math.floor(1000000000 + Math.random() * 8000000000));
    ownerAPhoneDigits = `91${randDigits}`;
    ownerAPhoneE164 = `+${ownerAPhoneDigits}`;
    staffAPhoneE164 = `+91${String(Math.floor(1000000000 + Math.random() * 8000000000))}`;
    const ownerBPhoneE164 = `+91${String(Math.floor(1000000000 + Math.random() * 8000000000))}`;

    ownerA = await createAuthUserAndToken(env, supabaseAdmin, {
      email: `dash-owner-a-${suffix}@hisabai.test`,
      phone: ownerAPhoneE164,
    });
    staffA = await createAuthUserAndToken(env, supabaseAdmin, {
      email: `dash-staff-a-${suffix}@hisabai.test`,
      phone: staffAPhoneE164,
    });
    ownerB = await createAuthUserAndToken(env, supabaseAdmin, {
      email: `dash-owner-b-${suffix}@hisabai.test`,
      phone: ownerBPhoneE164,
    });

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Asha Kirana Owner', 'hinglish'),
         ($3, $4, 'Raju Staff', 'hinglish'),
         ($5, $6, 'Other Owner', 'hinglish')`,
      [ownerA.id, ownerAPhoneE164, staffA.id, staffAPhoneE164, ownerB.id, ownerBPhoneE164],
    );

    bizAId = crypto.randomUUID();
    bizBId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Asha Kirana Store', 'shopkeeper', 'trial'),
         ($2, 'Beta Dairy Farm', 'dairy', 'trial')`,
      [bizAId, bizBId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'staff', 'active'),
         ($4, $5, 'owner', 'active')`,
      [bizAId, ownerA.id, staffA.id, bizBId, ownerB.id],
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('reflects a transaction created via WhatsApp webhook on dashboard summary, list, and ledger endpoints with identical balance', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId)
      .send({ name: 'Ramesh', phone: '9876500112' });
    expect(custRes.status).toBe(201);
    const customerId = custRes.body.customer.id as string;

    const sendWa = async (msgId: string, msg: Record<string, unknown>) => {
      const body = buildWaPayload(ownerAPhoneDigits, msgId, msg);
      const sig = computeMetaSignature(Buffer.from(body, 'utf8'), env.WHATSAPP_APP_SECRET);
      const res = await request(app)
        .post('/api/webhooks/whatsapp')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);
      expect(res.status).toBe(200);
      await processorRef!.waitForIdle();
    };

    await sendWa(`wamid.dash1.${crypto.randomUUID()}`, {
      type: 'text',
      text: { body: 'Ramesh ko 500 udhaar' },
    });
    await sendWa(`wamid.dash2.${crypto.randomUUID()}`, {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'confirm_yes', title: 'Haan' },
      },
    });

    const summaryRes = await request(app)
      .get('/api/ledger/summary')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.total_outstanding).toBe('500.00');
    expect(summaryRes.body.today.credit_added).toBe('500.00');

    const txRes = await request(app)
      .get('/api/transactions?limit=10&offset=0')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId);
    expect(txRes.status).toBe(200);
    expect(txRes.body.total).toBeGreaterThanOrEqual(1);
    expect(txRes.body.transactions[0]).toMatchObject({
      customer_id: customerId,
      customer_name: 'Ramesh',
      transaction_type: 'CREDIT',
      amount: '500.00',
      is_reversed: false,
    });

    const ledgerRes = await request(app)
      .get(`/api/ledger/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.current_balance).toBe('500.00');
  });

  it('enforces staff role restrictions, cross-tenant isolation, staff list, and language persistence', async () => {
    const membersRes = await request(app)
      .get(`/api/businesses/${bizAId}/members`)
      .set('Authorization', `Bearer ${staffA.accessToken}`);
    expect(membersRes.status).toBe(200);
    expect(membersRes.body.members).toHaveLength(2);
    expect(membersRes.body.members.map((m: { role: string }) => m.role)).toEqual([
      'owner',
      'staff',
    ]);

    const patchLangRes = await request(app)
      .patch('/api/me')
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .send({ language: 'en' });
    expect(patchLangRes.status).toBe(200);
    expect(patchLangRes.body.profile.language).toBe('en');

    const crossMembersRes = await request(app)
      .get(`/api/businesses/${bizAId}/members`)
      .set('Authorization', `Bearer ${ownerB.accessToken}`);
    expect(crossMembersRes.status).toBe(403);

    const crossMonthlyRes = await request(app)
      .get('/api/reports/monthly')
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', bizAId);
    expect(crossMonthlyRes.status).toBe(403);
  });

  it('generates server-side PDF statements whose extracted totals match ledger totals', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId)
      .send({ name: 'Mohan Dairy', phone: '9876511223' });
    expect(custRes.status).toBe(201);
    const customerId = custRes.body.customer.id as string;

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: '1500.00',
        description: 'Milk cans credit',
        idempotency_key: `pdf-credit-${crypto.randomUUID()}`,
      });

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId)
      .send({
        customer_id: customerId,
        transaction_type: 'PAYMENT',
        amount: '450.00',
        description: 'Part cash payment',
        idempotency_key: `pdf-pay-${crypto.randomUUID()}`,
      });

    const ledgerRes = await request(app)
      .get(`/api/ledger/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.opening_balance).toBe('0.00');
    expect(ledgerRes.body.closing_balance).toBe('1050.00');
    expect(ledgerRes.body.current_balance).toBe('1050.00');

    const pdfRes = await request(app)
      .get(`/api/reports/statement.pdf?customer_id=${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', bizAId)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');

    const pdfBuffer = pdfRes.body as Buffer;
    expect(pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const extracted = await extractText(new Uint8Array(pdfBuffer), { mergePages: true });
    expect(extracted.text).toContain('Asha Kirana Store');
    expect(extracted.text).toContain('Mohan Dairy');
    expect(extracted.text).toContain('Opening Balance: Rs. 0.00');
    expect(extracted.text).toContain('Closing Balance: Rs. 1,050.00');
    expect(extracted.text).toContain('Current Outstanding: Rs. 1,050.00');
    expect(extracted.text).toContain('+Rs. 1,500.00');
    expect(extracted.text).toContain('-Rs. 450.00');
  });

  it('serves paginated customers/transactions and monthly/trend/outstanding JSON and PDF reports', async () => {
    const [
      custPageRes,
      monthlyRes,
      dailyTrendRes,
      monthlyTrendRes,
      outRes,
      dailyPdf,
      monthlyPdf,
      outPdf,
    ] = await Promise.all([
      request(app)
        .get('/api/customers?filter=due&limit=1&offset=0')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/monthly')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/trend?granularity=daily')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/trend?granularity=monthly')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/outstanding')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/daily.pdf')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/monthly.pdf')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
      request(app)
        .get('/api/reports/outstanding.pdf')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', bizAId),
    ]);

    expect(custPageRes.status).toBe(200);
    expect(custPageRes.body.customers).toHaveLength(1);
    expect(custPageRes.body.total).toBeGreaterThanOrEqual(2);

    expect(monthlyRes.status).toBe(200);
    expect(monthlyRes.body.timezone).toBe('Asia/Kolkata');
    expect(monthlyRes.body.total_outstanding).toBe('1550.00');

    expect(dailyTrendRes.status).toBe(200);
    expect(dailyTrendRes.body.points).toHaveLength(14);
    expect(monthlyTrendRes.status).toBe(200);
    expect(monthlyTrendRes.body.points).toHaveLength(6);

    expect(outRes.status).toBe(200);
    expect(outRes.body.total_outstanding).toBe('1550.00');
    expect(outRes.body.customers[0].name).toBe('Mohan Dairy');

    expect(dailyPdf.status).toBe(200);
    expect(dailyPdf.headers['content-type']).toContain('application/pdf');
    expect(monthlyPdf.status).toBe(200);
    expect(monthlyPdf.headers['content-type']).toContain('application/pdf');
    expect(outPdf.status).toBe(200);
    expect(outPdf.headers['content-type']).toContain('application/pdf');
  });
});
