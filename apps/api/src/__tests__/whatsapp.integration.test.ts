import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntentResult } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { checkDbConnection, createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';
import type { AIProvider } from '../modules/ai/types.js';
import { createCustomerService } from '../modules/khata/customerService.js';
import { createLedgerService } from '../modules/khata/ledgerService.js';
import { createOnboardingService, phoneToInternalEmail } from '../modules/onboarding/service.js';
import { parseWhatsAppCommand } from '../modules/whatsapp/commandRouter.js';
import {
  createInboundWhatsAppProcessor,
  PENDING_ACTION_TTL_MS,
} from '../modules/whatsapp/inboundProcessor.js';
import type { WhatsAppMediaClient } from '../modules/whatsapp/mediaClient.js';
import { computeMetaSignature } from '../modules/whatsapp/signature.js';
import type {
  WhatsAppButton,
  WhatsAppClient,
  WhatsAppListOptions,
} from '../modules/whatsapp/whatsappClient.js';
import type { DbPoolLike } from '../services/auditLog.js';
import { createMagicLinkService } from '../services/magicLink.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

type RecordedOutbound =
  | { kind: 'text'; to: string; body: string }
  | { kind: 'buttons'; to: string; body: string; buttons: WhatsAppButton[] }
  | { kind: 'list'; to: string; options: WhatsAppListOptions }
  | { kind: 'template'; to: string; name: string };

function createRecordingWhatsAppClient() {
  const sent: RecordedOutbound[] = [];
  const client: WhatsAppClient = {
    async sendText(to, body) {
      sent.push({ kind: 'text', to, body });
    },
    async sendButtons(to, body, buttons) {
      sent.push({ kind: 'buttons', to, body, buttons });
    },
    async sendList(to, options) {
      sent.push({ kind: 'list', to, options });
    },
    async sendTemplate(to, options) {
      sent.push({ kind: 'template', to, name: options.name });
    },
  };
  return { client, sent };
}

function buildWebhookBody(params: {
  fromDigits: string;
  messageId: string;
  message: Record<string, unknown>;
}): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-test',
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
}

function createTestAIProvider(): AIProvider {
  return {
    async extractIntent(input): Promise<IntentResult> {
      const parsed = parseWhatsAppCommand(input.message);
      switch (parsed.type) {
        case 'CREDIT':
          return {
            intent: 'add_transaction',
            customer_name: parsed.customerQuery,
            amount: parsed.amount,
            transaction_type: 'CREDIT',
            currency: 'INR',
            confidence: 0.95,
            requires_confirmation: true,
          };
        case 'PAYMENT':
          return {
            intent: 'record_payment',
            customer_name: parsed.customerQuery,
            amount: parsed.amount,
            currency: 'INR',
            confidence: 0.95,
            requires_confirmation: true,
          };
        case 'BALANCE':
          return {
            intent: 'check_balance',
            customer_name: parsed.query,
            confidence: 0.95,
          };
        case 'DAILY_SUMMARY':
          return {
            intent: 'get_daily_summary',
            confidence: 0.95,
          };
        case 'SWITCH_BUSINESS':
          return {
            intent: 'switch_business',
            confidence: 0.95,
          };
        default:
          return {
            intent: 'unknown',
            confidence: 0.2,
          };
      }
    },
    async transcribe(): Promise<string> {
      return 'hisab';
    },
  };
}

function createTestMediaClient(): WhatsAppMediaClient {
  return {
    async downloadMedia() {
      return { buffer: Buffer.from('fake-ogg'), mimeType: 'audio/ogg' };
    },
  };
}

describe('WhatsApp Cloud API webhook & end-to-end flow integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;

  beforeAll(() => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });
    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('handles GET verify challenge and rejects invalid POST signatures while accepting valid signatures', async () => {
    const recorder = createRecordingWhatsAppClient();
    let processorRef: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

    const app = createApp({
      env,
      pool,
      whatsappClient: recorder.client,
      aiProvider: createTestAIProvider(),
      mediaClient: createTestMediaClient(),
      checkDb: () => checkDbConnection(pool),
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    const badVerify = await request(app)
      .get('/api/webhooks/whatsapp')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'ch123' });
    expect(badVerify.status).toBe(403);

    const okVerify = await request(app).get('/api/webhooks/whatsapp').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': env.WHATSAPP_VERIFY_TOKEN,
      'hub.challenge': 'ch123',
    });
    expect(okVerify.status).toBe(200);
    expect(okVerify.text).toBe('ch123');

    const rawPayload = buildWebhookBody({
      fromDigits: '919900112233',
      messageId: `wamid.sig.${crypto.randomUUID()}`,
      message: { type: 'text', text: { body: 'Hi' } },
    });

    const invalidSigRes = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', 'sha256=' + '0'.repeat(64))
      .send(rawPayload);
    expect(invalidSigRes.status).toBe(401);

    const validSig = computeMetaSignature(Buffer.from(rawPayload, 'utf8'), env.WHATSAPP_APP_SECRET);
    const queueFailureApp = createApp({
      env,
      pool: {
        connect: pool.connect.bind(pool),
        query(sql, values) {
          if (sql.includes('INSERT INTO public.whatsapp_messages')) {
            return Promise.reject(new Error('Simulated queue write failure'));
          }
          return pool.query(sql, values);
        },
      },
      whatsappClient: recorder.client,
    });
    const unavailable = await request(queueFailureApp)
      .post('/api/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', validSig)
      .send(rawPayload);
    expect(unavailable.status).toBe(500);
    expect(recorder.sent).toEqual([]);

    const validSigRes = await request(app)
      .post('/api/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', validSig)
      .send(rawPayload);
    expect(validSigRes.status).toBe(200);

    await processorRef!.waitForIdle();
    // Unknown number entered SPEC 02b onboarding
    expect(recorder.sent[0]?.kind).toBe('text');
    if (recorder.sent[0]?.kind === 'text') {
      expect(recorder.sent[0].body).toContain('HisabAI mein aapka swagat');
    }
  });

  it('deduplicates 3x identical webhook deliveries, handles audio/status, and expires pending confirmations after 5 minutes', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const phoneDigits = `9194${Math.floor(10000000 + Math.random() * 89999999)}`;
    const phoneE164 = `+${phoneDigits}`;

    const { data: userData } = await supabaseAdmin.auth.admin.createUser({
      phone: phoneE164,
      phone_confirm: true,
      email: phoneToInternalEmail(phoneE164),
      email_confirm: true,
    });
    const userId = userData.user!.id;
    const bizId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Shopkeeper 1', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, $2, 'shopkeeper', 'trial')`,
      [bizId, `Kirana ${suffix}`],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [bizId, userId],
    );

    const customerService = createCustomerService(pool);
    const customer = await customerService.create(
      { businessId: bizId, actorId: userId, role: 'owner' },
      { name: 'Ramesh' },
    );

    let fakeNow = new Date('2026-12-14T15:00:00.000Z');
    const recorder = createRecordingWhatsAppClient();
    let processorRef: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

    const app = createApp({
      env,
      pool,
      whatsappClient: recorder.client,
      aiProvider: createTestAIProvider(),
      mediaClient: createTestMediaClient(),
      now: () => fakeNow,
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    async function deliverSigned(body: string) {
      const sig = computeMetaSignature(Buffer.from(body, 'utf8'), env.WHATSAPP_APP_SECRET);
      const res = await request(app)
        .post('/api/webhooks/whatsapp')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);
      expect(res.status).toBe(200);
      await processorRef!.waitForIdle();
    }

    // 1. Send "udhaar Ramesh 500" -> receives [Haan] [Nahi] buttons
    await deliverSigned(
      buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.udhaar.${suffix}`,
        message: { type: 'text', text: { body: 'udhaar Ramesh 500' } },
      }),
    );
    const confirmPrompt = recorder.sent.at(-1);
    expect(confirmPrompt?.kind).toBe('buttons');
    if (confirmPrompt?.kind === 'buttons') {
      expect(confirmPrompt.buttons.map((b) => b.title)).toEqual(['Haan', 'Nahi']);
    }

    // 2. Deliver the exact same "Haan" webhook 3 times -> must create ONLY 1 transaction & 1 ledger row
    const haanBody = buildWebhookBody({
      fromDigits: phoneDigits,
      messageId: `wamid.haan.dup.${suffix}`,
      message: {
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'confirm_yes', title: 'Haan' },
        },
      },
    });
    await deliverSigned(haanBody);
    await deliverSigned(haanBody);
    await deliverSigned(haanBody);

    const txRows = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.transactions WHERE business_id = $1`,
      [bizId],
    );
    expect(Number(txRows.rows[0]?.count)).toBe(1);

    const updatedCustomer = await customerService.getById(bizId, customer.id);
    expect(updatedCustomer.balance).toBe('500.00');

    // 3. Test 5-minute expiry: start "jama Ramesh 200", advance > 5 minutes, then send "Haan"
    await deliverSigned(
      buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.jama.${suffix}`,
        message: { type: 'text', text: { body: 'jama Ramesh 200' } },
      }),
    );

    fakeNow = new Date(fakeNow.getTime() + PENDING_ACTION_TTL_MS + 5000);
    await deliverSigned(
      buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.haan.exp.${suffix}`,
        message: { type: 'text', text: { body: 'Haan' } },
      }),
    );

    const expiredReply = recorder.sent.at(-1);
    expect(expiredReply?.kind).toBe('text');
    if (expiredReply?.kind === 'text') {
      expect(expiredReply.body.toLowerCase()).toContain('expire');
    }

    // Balance must still be 500.00 (expired Haan did nothing)
    const afterExpiry = await customerService.getById(bizId, customer.id);
    expect(afterExpiry.balance).toBe('500.00');

    // 4. Audio message stores media reference and replies politely
    await deliverSigned(
      buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.audio.${suffix}`,
        message: { type: 'audio', audio: { id: `media_${suffix}`, voice: true } },
      }),
    );
    const audioDb = await pool.query<{ content_reference: string; processing_status: string }>(
      `SELECT content_reference, processing_status::text
       FROM public.whatsapp_messages
       WHERE message_id = $1`,
      [`wamid.audio.${suffix}`],
    );
    expect(audioDb.rows[0]).toEqual({
      content_reference: `audio:media_${suffix}`,
      processing_status: 'done',
    });

    // 5. Status callback is logged and creates no whatsapp_messages row
    const statusBody = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-test',
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  {
                    id: `wamid.status.${suffix}`,
                    status: 'delivered',
                    timestamp: '1700000010',
                    recipient_id: phoneDigits,
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await deliverSigned(statusBody);
    const statusDb = await pool.query(
      `SELECT id FROM public.whatsapp_messages WHERE message_id = $1`,
      [`wamid.status.${suffix}`],
    );
    expect(statusDb.rows.length).toBe(0);
  });

  it('prompts multi-business users to choose a business and persists selection in conversation_state', async () => {
    const phoneDigits = `9195${Math.floor(10000000 + Math.random() * 89999999)}`;
    const phoneE164 = `+${phoneDigits}`;
    const { data: userData } = await supabaseAdmin.auth.admin.createUser({
      phone: phoneE164,
      phone_confirm: true,
      email: phoneToInternalEmail(phoneE164),
      email_confirm: true,
    });
    const userId = userData.user!.id;
    const biz1Id = crypto.randomUUID();
    const biz2Id = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Multi Owner', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Alpha Kirana', 'shopkeeper', 'trial'),
         ($2, 'Beta Dairy', 'dairy', 'trial')`,
      [biz1Id, biz2Id],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $3, 'owner', 'active'),
         ($2, $3, 'owner', 'active')`,
      [biz1Id, biz2Id, userId],
    );

    const customerService = createCustomerService(pool);
    await customerService.create(
      { businessId: biz2Id, actorId: userId, role: 'owner' },
      { name: 'Gopi' },
    );

    const recorder = createRecordingWhatsAppClient();
    let processorRef: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;
    const app = createApp({
      env,
      pool,
      whatsappClient: recorder.client,
      aiProvider: createTestAIProvider(),
      mediaClient: createTestMediaClient(),
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    async function sendSigned(messageId: string, message: Record<string, unknown>) {
      const body = buildWebhookBody({ fromDigits: phoneDigits, messageId, message });
      const sig = computeMetaSignature(Buffer.from(body, 'utf8'), env.WHATSAPP_APP_SECRET);
      const res = await request(app)
        .post('/api/webhooks/whatsapp')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);
      expect(res.status).toBe(200);
      await processorRef!.waitForIdle();
    }

    // 1. First message asks which business
    await sendSigned(`wamid.m1.${crypto.randomUUID()}`, { type: 'text', text: { body: 'hisab' } });
    const listMsg = recorder.sent.at(-1);
    expect(listMsg?.kind).toBe('list');
    if (listMsg?.kind === 'list') {
      expect(listMsg.options.rows.map((r) => r.id)).toEqual([`biz:${biz1Id}`, `biz:${biz2Id}`]);
    }

    // 2. User selects Beta Dairy (biz2)
    await sendSigned(`wamid.m2.${crypto.randomUUID()}`, {
      type: 'interactive',
      interactive: {
        type: 'list_reply',
        list_reply: { id: `biz:${biz2Id}`, title: 'Beta Dairy' },
      },
    });

    // 3. Subsequent message stays in Beta Dairy and finds Gopi
    await sendSigned(`wamid.m3.${crypto.randomUUID()}`, {
      type: 'text',
      text: { body: 'udhaar Gopi 1500' },
    });
    const confirmMsg = recorder.sent.at(-1);
    expect(confirmMsg?.kind).toBe('buttons');
    if (confirmMsg?.kind === 'buttons') {
      expect(confirmMsg.body).toContain('Beta Dairy');
      expect(confirmMsg.body).toContain('₹1,500');
    }
  });

  it('sends friendly failure message and creates zero ledger rows when DB transaction fails on confirmation', async () => {
    const phoneDigits = `9196${Math.floor(10000000 + Math.random() * 89999999)}`;
    const phoneE164 = `+${phoneDigits}`;
    const { data: userData } = await supabaseAdmin.auth.admin.createUser({
      phone: phoneE164,
      phone_confirm: true,
      email: phoneToInternalEmail(phoneE164),
      email_confirm: true,
    });
    const userId = userData.user!.id;
    const bizId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Fail Owner', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, 'Fail Test Kirana', 'shopkeeper', 'trial')`,
      [bizId],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [bizId, userId],
    );

    const customerService = createCustomerService(pool);
    const customer = await customerService.create(
      { businessId: bizId, actorId: userId, role: 'owner' },
      { name: 'Kishan' },
    );

    // Force DB failure when ledgerService tries to write transactions
    const failingPool: DbPoolLike = {
      query: pool.query.bind(pool),
      async connect() {
        const client = await pool.connect();
        const origQuery = client.query.bind(client);
        return new Proxy(client, {
          get(target, prop, receiver) {
            if (prop === 'query') {
              return (sql: string, values?: unknown[]) => {
                if (typeof sql === 'string' && sql.includes('INSERT INTO public.transactions')) {
                  return Promise.reject(new Error('Simulated DB write failure'));
                }
                return origQuery(sql, values);
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        });
      },
    };

    const recorder = createRecordingWhatsAppClient();
    const magicLinkService = createMagicLinkService({ env, pool, supabaseAdmin });
    const onboardingService = createOnboardingService({
      pool,
      supabaseAdmin,
      createMagicLink: magicLinkService.createMagicLink,
    });
    const ledgerService = createLedgerService({ pool: failingPool });
    const processor = createInboundWhatsAppProcessor({
      pool,
      whatsappClient: recorder.client,
      onboardingService,
      customerService,
      ledgerService,
      aiProvider: createTestAIProvider(),
      mediaClient: createTestMediaClient(),
    });

    await processor.processWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    from: phoneDigits,
                    id: `wamid.fail.1.${crypto.randomUUID()}`,
                    type: 'text',
                    text: { body: 'udhaar Kishan 400' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const pendingResult = await pool.query<{ pending_action: unknown }>(
      'SELECT pending_action FROM public.conversation_state WHERE phone_e164 = $1',
      [phoneE164],
    );
    const confirmedAction = pendingResult.rows[0]?.pending_action;
    expect(confirmedAction).toMatchObject({ kind: 'confirm_tx' });

    const failMsgId = `wamid.fail.2.${crypto.randomUUID()}`;
    await processor.processWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    from: phoneDigits,
                    id: failMsgId,
                    type: 'text',
                    text: { body: 'Haan' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const lastReply = recorder.sent.at(-1);
    expect(lastReply?.kind).toBe('text');
    if (lastReply?.kind === 'text') {
      expect(lastReply.body).toContain('Maaf kijiye');
      expect(lastReply.body).not.toContain('Done!');
    }

    const ledgerRes = await pool.query(
      `SELECT id FROM public.ledger_entries WHERE business_id = $1 AND customer_id = $2`,
      [bizId, customer.id],
    );
    expect(ledgerRes.rows.length).toBe(0);

    const msgStatusRes = await pool.query<{ processing_status: string }>(
      `SELECT processing_status::text FROM public.whatsapp_messages WHERE message_id = $1`,
      [failMsgId],
    );
    expect(msgStatusRes.rows[0]?.processing_status).toBe('failed');

    // Recover a different delivery interrupted after consuming the pending confirmation.
    const interrupted = {
      from: phoneDigits,
      id: `wamid.interrupted.${crypto.randomUUID()}`,
      type: 'text' as const,
      text: { body: 'Haan' },
    };
    await pool.query(
      `INSERT INTO public.whatsapp_messages
         (sender_phone, message_id, message_type, inbound_message, confirmed_action, processing_status, created_at)
       VALUES ($1, $2, 'text', $3::jsonb, $4::jsonb, 'processing', now() - interval '6 seconds')`,
      [phoneE164, interrupted.id, JSON.stringify(interrupted), JSON.stringify(confirmedAction)],
    );
    const restarted = createInboundWhatsAppProcessor({
      pool,
      whatsappClient: recorder.client,
      onboardingService,
      customerService,
      ledgerService: createLedgerService({ pool }),
      aiProvider: createTestAIProvider(),
    });
    await restarted.drainQueue();
    await restarted.processWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { messages: [interrupted] } }] }],
    });
    expect(await createLedgerService({ pool }).getBalance(bizId, customer.id)).toMatchObject({
      balance: '400.00',
    });
    const recovered = await pool.query(
      `SELECT processing_status, inbound_message, confirmed_action
       FROM public.whatsapp_messages WHERE message_id = $1`,
      [interrupted.id],
    );
    expect(recovered.rows).toEqual([
      { processing_status: 'done', inbound_message: null, confirmed_action: null },
    ]);
  });

  it('prevents duplicate customer creation on parallel [Haan] double-tap confirmations', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    const phoneDigits = `9196${Math.floor(10000000 + Math.random() * 89999999)}`;
    const phoneE164 = `+${phoneDigits}`;

    const { data: userData } = await supabaseAdmin.auth.admin.createUser({
      email: `wa-double-${suffix}@hisabai.test`,
      phone: phoneE164,
      password: `HisabAI-WA-${suffix}!`,
      email_confirm: true,
      phone_confirm: true,
    });
    const userId = userData.user!.id;
    const bizId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language) VALUES ($1, $2, 'DoubleTap Owner', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status) VALUES ($1, $2, 'shopkeeper', 'active')`,
      [bizId, `DoubleTap Shop ${suffix}`],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')`,
      [bizId, userId],
    );

    await pool.query(
      `INSERT INTO public.conversation_state (phone_e164, active_business_id, pending_action, expires_at)
       VALUES ($1, $2, $3::jsonb, $4)`,
      [
        phoneE164,
        bizId,
        JSON.stringify({
          kind: 'confirm_add_customer',
          business_id: bizId,
          customer_name: `Nameless ${suffix}`,
          phone: null,
          idempotency_key: `wa:add-${suffix}`,
        }),
        new Date(Date.now() + 5 * 60_000).toISOString(),
      ],
    );

    const recorder = createRecordingWhatsAppClient();
    const customerService = createCustomerService(pool);
    const ledgerService = createLedgerService({ pool });
    const magicLinkService = createMagicLinkService({ env, pool, supabaseAdmin });
    const onboardingService = createOnboardingService({
      pool,
      supabaseAdmin,
      createMagicLink: magicLinkService.createMagicLink,
    });
    const processor = createInboundWhatsAppProcessor({
      pool,
      whatsappClient: recorder.client,
      onboardingService,
      customerService,
      ledgerService,
      aiProvider: createTestAIProvider(),
      mediaClient: createTestMediaClient(),
    });

    await Promise.all([
      processor.processWebhookPayload({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messages: [
                    {
                      from: phoneDigits,
                      id: `wamid.tap1.${suffix}`,
                      type: 'interactive',
                      interactive: {
                        type: 'button_reply',
                        button_reply: { id: 'confirm_yes', title: 'Haan' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
      processor.processWebhookPayload({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messages: [
                    {
                      from: phoneDigits,
                      id: `wamid.tap2.${suffix}`,
                      type: 'interactive',
                      interactive: {
                        type: 'button_reply',
                        button_reply: { id: 'confirm_yes', title: 'Haan' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
    ]);

    const customersRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.customers WHERE business_id = $1 AND name = $2`,
      [bizId, `Nameless ${suffix}`],
    );
    expect(customersRes.rows).toHaveLength(1);
  });

  it('sends a valid magic link when user asks for magic link or dashboard (direct shortcut & AI open_dashboard intent)', async () => {
    const phoneDigits = `9198${Math.floor(10000000 + Math.random() * 89999999)}`;
    const phoneE164 = `+${phoneDigits}`;
    const { data: userData } = await supabaseAdmin.auth.admin.createUser({
      phone: phoneE164,
      phone_confirm: true,
      email: phoneToInternalEmail(phoneE164),
      email_confirm: true,
    });
    const userId = userData.user!.id;
    const bizId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES ($1, $2, 'Dashboard Owner', 'hinglish')`,
      [userId, phoneE164],
    );
    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES ($1, 'Adhikari Kirana', 'shopkeeper', 'trial')`,
      [bizId],
    );
    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [bizId, userId],
    );

    const recorder = createRecordingWhatsAppClient();
    let processorRef: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;
    let aiExtractCalls = 0;
    const aiProvider: AIProvider = {
      async extractIntent(input): Promise<IntentResult> {
        aiExtractCalls += 1;
        if (input.message.toLowerCase().includes('portal')) {
          return {
            intent: 'open_dashboard',
            confidence: 0.96,
          };
        }
        return { intent: 'unknown', confidence: 0.2 };
      },
      async transcribe(): Promise<string> {
        return 'hisab';
      },
    };

    const app = createApp({
      env,
      pool,
      whatsappClient: recorder.client,
      aiProvider,
      mediaClient: createTestMediaClient(),
      exchangeUserForSession: async () => ({
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
      }),
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    async function sendSignedText(text: string) {
      const body = buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.magic.${crypto.randomUUID()}`,
        message: { type: 'text', text: { body: text } },
      });
      const sig = computeMetaSignature(Buffer.from(body, 'utf8'), env.WHATSAPP_APP_SECRET);
      const res = await request(app)
        .post('/api/webhooks/whatsapp')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);
      expect(res.status).toBe(200);
      await processorRef!.waitForIdle();
    }

    // 1. Direct Hinglish shortcut: "magic link do"
    await sendSignedText('magic link do');
    const firstReply = recorder.sent.at(-1);
    expect(firstReply?.kind).toBe('text');
    expect(aiExtractCalls).toBe(0);
    if (firstReply?.kind === 'text') {
      expect(firstReply.body).toContain('Adhikari Kirana');
      expect(firstReply.body).toContain(`${env.API_PUBLIC_URL}/api/auth/magic-link/`);
      const token = firstReply.body.split('/api/auth/magic-link/')[1]?.trim();
      expect(token).toBeTruthy();
      const consumeRes = await request(app).get(`/api/auth/magic-link/${token}`);
      expect(consumeRes.status).toBe(302);
      expect(consumeRes.headers['location']).toContain(env.WEB_APP_URL);
    }

    // 2. Direct Hinglish shortcut: "dashboard dikhaoo"
    await sendSignedText('dashboard dikhaoo');
    const secondReply = recorder.sent.at(-1);
    expect(secondReply?.kind).toBe('text');
    expect(aiExtractCalls).toBe(0);
    if (secondReply?.kind === 'text') {
      expect(secondReply.body).toContain(`${env.API_PUBLIC_URL}/api/auth/magic-link/`);
    }

    // 3. Natural conversational phrase via AI open_dashboard intent
    await sendSignedText('bhai mujhe web portal kholna hai link bhej do');
    const thirdReply = recorder.sent.at(-1);
    expect(thirdReply?.kind).toBe('text');
    expect(aiExtractCalls).toBe(1);
    if (thirdReply?.kind === 'text') {
      expect(thirdReply.body).toContain(`${env.API_PUBLIC_URL}/api/auth/magic-link/`);
    }
  });

  it('supports voice notes during onboarding by transcribing shop name before falling back', async () => {
    const phoneDigits = `9197${Math.floor(10000000 + Math.random() * 89999999)}`;
    const recorder = createRecordingWhatsAppClient();
    let processorRef: ReturnType<typeof createInboundWhatsAppProcessor> | undefined;

    const voiceMap: Record<string, string> = {
      'voice-onboard-1': 'Swastik Kirana',
      'voice-onboard-2': 'Kirana',
      'voice-onboard-3': 'skip',
    };
    const mediaClient: WhatsAppMediaClient = {
      async downloadMedia(mediaId) {
        return { buffer: Buffer.from(mediaId, 'utf8'), mimeType: 'audio/ogg' };
      },
    };
    const aiProvider: AIProvider = {
      ...createTestAIProvider(),
      async transcribe(audio) {
        return voiceMap[audio.audioBuffer.toString('utf8')] ?? '';
      },
    };

    const app = createApp({
      env,
      pool,
      whatsappClient: recorder.client,
      aiProvider,
      mediaClient,
      onWebhookProcessorReady: (p) => {
        processorRef = p;
      },
    });

    async function sendSigned(message: Record<string, unknown>) {
      const body = buildWebhookBody({
        fromDigits: phoneDigits,
        messageId: `wamid.vonboard.${crypto.randomUUID()}`,
        message,
      });
      const sig = computeMetaSignature(Buffer.from(body, 'utf8'), env.WHATSAPP_APP_SECRET);
      const res = await request(app)
        .post('/api/webhooks/whatsapp')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', sig)
        .send(body);
      expect(res.status).toBe(200);
      await processorRef!.waitForIdle();
    }

    await sendSigned({ type: 'text', text: { body: 'Namaste' } });
    await sendSigned({ type: 'audio', audio: { id: 'voice-onboard-1', voice: true } });
    const askType = recorder.sent.at(-1);
    expect(askType?.kind).toBe('buttons');

    await sendSigned({ type: 'audio', audio: { id: 'voice-onboard-2', voice: true } });
    await sendSigned({ type: 'audio', audio: { id: 'voice-onboard-3', voice: true } });

    const completed = recorder.sent.at(-1);
    expect(completed?.kind).toBe('text');
    if (completed?.kind === 'text') {
      expect(completed.body).toContain('Swastik Kirana');
      expect(completed.body).toContain('/api/auth/magic-link/');
    }
  });
});
