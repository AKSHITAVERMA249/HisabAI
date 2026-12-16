import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Test-Password-2026!';

interface TestUserFixture {
  id: string;
  email: string;
  phone: string;
  client: SupabaseClient;
}

async function createConfirmedUser(
  env: ApiEnv,
  supabaseAdmin: SupabaseClient,
  email: string,
  phone: string,
): Promise<TestUserFixture> {
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
  });
  if (createError || !created.user) {
    throw new Error(`Failed creating test auth user: ${createError?.message ?? 'unknown'}`);
  }

  const userClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  const { error: signInError } = await userClient.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  if (signInError) {
    throw new Error(`Failed signing in test user: ${signInError.message}`);
  }

  return {
    id: created.user.id,
    email,
    phone,
    client: userClient,
  };
}

describe('PostgreSQL RLS & append-only audit_logs integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let supabaseAdmin: SupabaseClient;
  let anonClient: SupabaseClient;

  let userA: TestUserFixture;
  let userB: TestUserFixture;
  let userCStaff: TestUserFixture;
  let userDManager: TestUserFixture;

  let businessAId: string;
  let businessBId: string;
  let auditAId: string;
  let auditBId: string;

  const runSuffix = crypto.randomBytes(4).toString('hex');
  const phonePrefix = `+9191${Math.floor(10000000 + Math.random() * 89999999)}`;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
    });

    pool = createDbPool(env);
    supabaseAdmin = createSupabaseAdminClient(env);
    anonClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });

    const baseNum = BigInt(phonePrefix.slice(1));
    userA = await createConfirmedUser(
      env,
      supabaseAdmin,
      `rls-owner-a-${runSuffix}@hisabai.test`,
      `+${(baseNum + 1n).toString()}`,
    );
    userB = await createConfirmedUser(
      env,
      supabaseAdmin,
      `rls-owner-b-${runSuffix}@hisabai.test`,
      `+${(baseNum + 2n).toString()}`,
    );
    userCStaff = await createConfirmedUser(
      env,
      supabaseAdmin,
      `rls-staff-a-${runSuffix}@hisabai.test`,
      `+${(baseNum + 3n).toString()}`,
    );
    userDManager = await createConfirmedUser(
      env,
      supabaseAdmin,
      `rls-mgr-a-${runSuffix}@hisabai.test`,
      `+${(baseNum + 4n).toString()}`,
    );

    businessAId = crypto.randomUUID();
    businessBId = crypto.randomUUID();
    auditAId = crypto.randomUUID();
    auditBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Owner A', 'hinglish'),
         ($3, $4, 'Owner B', 'hinglish'),
         ($5, $6, 'Staff C', 'hinglish'),
         ($7, $8, 'Manager D', 'hinglish')`,
      [
        userA.id,
        userA.phone,
        userB.id,
        userB.phone,
        userCStaff.id,
        userCStaff.phone,
        userDManager.id,
        userDManager.phone,
      ],
    );

    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Business A Kirana', 'shopkeeper', 'trial'),
         ($2, 'Business B Dairy', 'dairy', 'active')`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'staff', 'active'),
         ($1, $4, 'manager', 'active'),
         ($5, $6, 'owner', 'active')`,
      [businessAId, userA.id, userCStaff.id, userDManager.id, businessBId, userB.id],
    );

    await pool.query(
      `INSERT INTO public.audit_logs (id, business_id, actor_id, action, resource_type, resource_id, metadata)
       VALUES
         ($1, $2, $3, 'business.created', 'business', $4, '{"seed":"A"}'::jsonb),
         ($5, $6, $7, 'business.created', 'business', $8, '{"seed":"B"}'::jsonb)`,
      [auditAId, businessAId, userA.id, businessAId, auditBId, businessBId, userB.id, businessBId],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('prevents user A from reading user B profile, business, members, or audit logs', async () => {
    const bizRes = await userA.client
      .from('businesses')
      .select('id, name')
      .in('id', [businessAId, businessBId]);
    expect(bizRes.error).toBeNull();
    expect(bizRes.data?.map((r) => r.id)).toEqual([businessAId]);

    const membersRes = await userA.client
      .from('business_members')
      .select('business_id, user_id, role')
      .in('business_id', [businessAId, businessBId]);
    expect(membersRes.error).toBeNull();
    expect(membersRes.data?.every((r) => r.business_id === businessAId)).toBe(true);
    expect(membersRes.data?.length).toBe(3);

    const auditRes = await userA.client
      .from('audit_logs')
      .select('id, business_id')
      .in('id', [auditAId, auditBId]);
    expect(auditRes.error).toBeNull();
    expect(auditRes.data?.map((r) => r.id)).toEqual([auditAId]);

    const profileRes = await userA.client
      .from('users_profile')
      .select('id, name')
      .in('id', [userA.id, userB.id]);
    expect(profileRes.error).toBeNull();
    expect(profileRes.data?.map((r) => r.id)).toEqual([userA.id]);
  });

  it('allows owner and manager to read audit_logs, while staff cannot read audit_logs', async () => {
    const staffBiz = await userCStaff.client.from('businesses').select('id').eq('id', businessAId);
    expect(staffBiz.error).toBeNull();
    expect(staffBiz.data?.length).toBe(1);

    const staffAudit = await userCStaff.client
      .from('audit_logs')
      .select('id')
      .eq('business_id', businessAId);
    expect(staffAudit.error).toBeNull();
    expect(staffAudit.data).toEqual([]);

    const managerAudit = await userDManager.client
      .from('audit_logs')
      .select('id')
      .eq('business_id', businessAId);
    expect(managerAudit.error).toBeNull();
    expect(managerAudit.data?.map((r) => r.id)).toEqual([auditAId]);
  });

  it('denies anon all reads across all four tables and blocks helper RPC calls', async () => {
    for (const table of ['users_profile', 'businesses', 'business_members', 'audit_logs']) {
      const res = await anonClient.from(table).select('*');
      expect(res.data).toBeNull();
      expect(res.error).not.toBeNull();
    }

    const rpcMember = await anonClient.rpc('is_business_member', {
      p_business_id: businessAId,
    });
    expect(rpcMember.error).not.toBeNull();

    const rpcRole = await anonClient.rpc('business_role', {
      p_business_id: businessAId,
    });
    expect(rpcRole.error).not.toBeNull();
  });

  it('keeps onboarding_sessions and magic_link_tokens unreadable and unwritable by anon and authenticated roles', async () => {
    for (const table of ['onboarding_sessions', 'magic_link_tokens']) {
      const anonRead = await anonClient.from(table).select('*');
      expect(anonRead.data).toBeNull();
      expect(anonRead.error).not.toBeNull();

      const authRead = await userA.client.from(table).select('*');
      expect(authRead.data).toBeNull();
      expect(authRead.error).not.toBeNull();
    }

    const authInsertSession = await userA.client.from('onboarding_sessions').insert({
      phone_e164: '+919999999999',
      state: 'NEW',
      expires_at: new Date().toISOString(),
    });
    expect(authInsertSession.error).not.toBeNull();

    const authInsertMagic = await userA.client.from('magic_link_tokens').insert({
      user_id: userA.id,
      token_hash: 'fakehash',
      expires_at: new Date().toISOString(),
    });
    expect(authInsertMagic.error).not.toBeNull();
  });

  it('enforces tenant RLS isolation on customers, transactions, ledger_entries, and customer_balances', async () => {
    const custAId = crypto.randomUUID();
    const custBId = crypto.randomUUID();
    const txAId = crypto.randomUUID();
    const txBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.customers (id, business_id, name, name_normalized)
       VALUES
         ($1, $2, 'RLS Cust A', 'rls cust a'),
         ($3, $4, 'RLS Cust B', 'rls cust b')`,
      [custAId, businessAId, custBId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.transactions (id, business_id, customer_id, transaction_type, amount, idempotency_key, created_by)
       VALUES
         ($1, $2, $3, 'CREDIT', 100.00, $4, $5),
         ($6, $7, $8, 'CREDIT', 200.00, $9, $10)`,
      [
        txAId,
        businessAId,
        custAId,
        `rls-tx-a-${runSuffix}`,
        userA.id,
        txBId,
        businessBId,
        custBId,
        `rls-tx-b-${runSuffix}`,
        userB.id,
      ],
    );

    await pool.query(
      `INSERT INTO public.ledger_entries (business_id, customer_id, transaction_id, entry_type, amount)
       VALUES
         ($1, $2, $3, 'CREDIT', 100.00),
         ($4, $5, $6, 'CREDIT', 200.00)`,
      [businessAId, custAId, txAId, businessBId, custBId, txBId],
    );

    // User A sees only Business A khata rows
    const custRes = await userA.client.from('customers').select('id').in('id', [custAId, custBId]);
    expect(custRes.error).toBeNull();
    expect(custRes.data?.map((r) => r.id)).toEqual([custAId]);

    const txRes = await userA.client.from('transactions').select('id').in('id', [txAId, txBId]);
    expect(txRes.error).toBeNull();
    expect(txRes.data?.map((r) => r.id)).toEqual([txAId]);

    const leRes = await userA.client
      .from('ledger_entries')
      .select('transaction_id')
      .in('transaction_id', [txAId, txBId]);
    expect(leRes.error).toBeNull();
    expect(leRes.data?.map((r) => r.transaction_id)).toEqual([txAId]);

    const balRes = await userA.client
      .from('customer_balances')
      .select('customer_id, balance')
      .in('customer_id', [custAId, custBId]);
    expect(balRes.error).toBeNull();
    expect(balRes.data?.length).toBe(1);
    expect(balRes.data?.[0]?.customer_id).toBe(custAId);

    // Anon cannot read any khata table or view
    for (const table of ['customers', 'transactions', 'ledger_entries', 'customer_balances']) {
      const anonRes = await anonClient.from(table).select('*');
      expect(anonRes.data).toBeNull();
      expect(anonRes.error).not.toBeNull();
    }

    // Authenticated client cannot insert into customers/transactions/ledger_entries directly
    const clientInsert = await userA.client.from('customers').insert({
      business_id: businessAId,
      name: 'Client Bypass',
      name_normalized: 'client bypass',
    });
    expect(clientInsert.error).not.toBeNull();

    // whatsapp_messages and conversation_state are unreadable and unwritable by anon and authenticated
    for (const table of ['whatsapp_messages', 'conversation_state']) {
      const anonRead = await anonClient.from(table).select('*');
      expect(anonRead.data).toBeNull();
      expect(anonRead.error).not.toBeNull();

      const authRead = await userA.client.from(table).select('*');
      expect(authRead.data).toBeNull();
      expect(authRead.error).not.toBeNull();
    }

    // ai_processing_logs: owner/manager can read own business logs; staff, cross-tenant, and anon denied
    const aiLogAId = crypto.randomUUID();
    const aiLogBId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.ai_processing_logs (id, business_id, intent, model, input_tokens, output_tokens, status, latency_ms)
       VALUES
         ($1, $2, 'add_transaction', 'gemini-2.5-flash', 100, 30, 'success', 120),
         ($3, $4, 'check_balance', 'gemini-2.5-flash', 80, 20, 'success', 90)`,
      [aiLogAId, businessAId, aiLogBId, businessBId],
    );

    const ownerAiLogs = await userA.client
      .from('ai_processing_logs')
      .select('id, business_id')
      .in('id', [aiLogAId, aiLogBId]);
    expect(ownerAiLogs.error).toBeNull();
    expect(ownerAiLogs.data?.map((r) => r.id)).toEqual([aiLogAId]);

    const managerAiLogs = await userDManager.client
      .from('ai_processing_logs')
      .select('id')
      .eq('id', aiLogAId);
    expect(managerAiLogs.error).toBeNull();
    expect(managerAiLogs.data?.map((r) => r.id)).toEqual([aiLogAId]);

    const staffAiLogs = await userCStaff.client
      .from('ai_processing_logs')
      .select('id')
      .eq('id', aiLogAId);
    expect(staffAiLogs.error).toBeNull();
    expect(staffAiLogs.data).toEqual([]);

    const anonAiLogs = await anonClient.from('ai_processing_logs').select('*');
    expect(anonAiLogs.data).toBeNull();
    expect(anonAiLogs.error).not.toBeNull();
  });

  it('blocks client INSERT/UPDATE/DELETE on businesses, business_members, and audit_logs, and allows only own users_profile UPDATE', async () => {
    const bizInsert = await userA.client
      .from('businesses')
      .insert({ name: 'Rogue', business_type: 'shopkeeper' });
    expect(bizInsert.error).not.toBeNull();

    const memberInsert = await userA.client.from('business_members').insert({
      business_id: businessAId,
      user_id: userB.id,
      role: 'owner',
    });
    expect(memberInsert.error).not.toBeNull();

    const auditInsert = await userA.client.from('audit_logs').insert({
      business_id: businessAId,
      actor_id: userA.id,
      action: 'forged',
      resource_type: 'business',
      resource_id: businessAId,
    });
    expect(auditInsert.error).not.toBeNull();

    const ownProfileUpdate = await userA.client
      .from('users_profile')
      .update({ name: 'Owner A Updated' })
      .eq('id', userA.id)
      .select('id, name');
    expect(ownProfileUpdate.error).toBeNull();
    expect(ownProfileUpdate.data?.[0]?.name).toBe('Owner A Updated');

    const foreignProfileUpdate = await userA.client
      .from('users_profile')
      .update({ name: 'Hacked B' })
      .eq('id', userB.id)
      .select('id');
    expect(foreignProfileUpdate.error).toBeNull();
    expect(foreignProfileUpdate.data).toEqual([]);
  });

  it('protects the disable flag and denies tenant reads on an existing session', async () => {
    const flagPrivilege = await pool.query<{ can_update: boolean }>(
      `SELECT has_column_privilege('authenticated', 'public.users_profile', 'disabled_at', 'UPDATE') AS can_update`,
    );
    expect(flagPrivilege.rows[0]?.can_update).toBe(false);

    await pool.query('UPDATE public.users_profile SET disabled_at = now() WHERE id = $1', [
      userA.id,
    ]);
    try {
      for (const table of ['businesses', 'business_members', 'audit_logs']) {
        const result = await userA.client.from(table).select('id');
        expect(result.error).toBeNull();
        expect(result.data).toEqual([]);
      }
    } finally {
      await pool.query('UPDATE public.users_profile SET disabled_at = NULL WHERE id = $1', [
        userA.id,
      ]);
    }

    const restored = await userA.client.from('businesses').select('id');
    expect(restored.error).toBeNull();
    expect(restored.data).toEqual([{ id: businessAId }]);
  });

  it('enforces append-only audit_logs by failing UPDATE and DELETE even via privileged DB role', async () => {
    await expect(
      pool.query(`UPDATE public.audit_logs SET action = 'tampered' WHERE id = $1`, [auditAId]),
    ).rejects.toThrow(/append-only/i);

    await expect(
      pool.query(`DELETE FROM public.audit_logs WHERE id = $1`, [auditAId]),
    ).rejects.toThrow(/append-only/i);
  });

  it('evaluates is_business_member and business_role SQL helpers accurately for authenticated claims', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userCStaff.id, role: 'authenticated' }),
      ]);

      const helperRes = await client.query<{
        member_a: boolean;
        member_b: boolean;
        role_a: string | null;
        role_b: string | null;
      }>(
        `SELECT
           public.is_business_member($1) AS member_a,
           public.is_business_member($2) AS member_b,
           public.business_role($1)::text AS role_a,
           public.business_role($2)::text AS role_b`,
        [businessAId, businessBId],
      );

      expect(helperRes.rows[0]).toEqual({
        member_a: true,
        member_b: false,
        role_a: 'staff',
        role_b: null,
      });

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('enforces tenant isolation and write protection on reminder and payment tables', async () => {
    const custAId = crypto.randomUUID();
    const custBId = crypto.randomUUID();
    const acctAId = crypto.randomUUID();
    const acctBId = crypto.randomUUID();
    const reqAId = crypto.randomUUID();
    const reqBId = crypto.randomUUID();
    const payAId = crypto.randomUUID();
    const payBId = crypto.randomUUID();
    const remAId = crypto.randomUUID();
    const remBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.customers (id, business_id, name, name_normalized, phone)
       VALUES
         ($1, $2, 'Cust A', 'cust a', '+919800001001'),
         ($3, $4, 'Cust B', 'cust b', '+919800001002')`,
      [custAId, businessAId, custBId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_reminder_settings (business_id, auto_reminders_enabled)
       VALUES ($1, true), ($2, false)`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.customer_reminder_preferences (business_id, customer_id, whatsapp_opt_in)
       VALUES ($1, $2, true), ($3, $4, false)`,
      [businessAId, custAId, businessBId, custBId],
    );

    await pool.query(
      `INSERT INTO public.merchant_payment_accounts (id, business_id, provider, provider_account_id, kyc_status)
       VALUES
         ($1, $2, 'mock', $3, 'verified'),
         ($4, $5, 'mock', $6, 'verified')`,
      [
        acctAId,
        businessAId,
        `acc_rls_a_${runSuffix}`,
        acctBId,
        businessBId,
        `acc_rls_b_${runSuffix}`,
      ],
    );

    await pool.query(
      `INSERT INTO public.payment_requests (
         id, business_id, customer_id, merchant_account_id, provider,
         provider_link_id, payment_url, amount_requested, status, idempotency_key
       )
       VALUES
         ($1, $2, $3, $4, 'mock', $5, 'https://mock.pay/a', 500.00, 'PENDING', $6),
         ($7, $8, $9, $10, 'mock', $11, 'https://mock.pay/b', 600.00, 'PENDING', $12)`,
      [
        reqAId,
        businessAId,
        custAId,
        acctAId,
        `link_rls_a_${runSuffix}`,
        `idem_a_${runSuffix}`,
        reqBId,
        businessBId,
        custBId,
        acctBId,
        `link_rls_b_${runSuffix}`,
        `idem_b_${runSuffix}`,
      ],
    );

    await pool.query(
      `INSERT INTO public.payments (
         id, business_id, customer_id, payment_request_id, provider, provider_payment_id, amount, status
       )
       VALUES
         ($1, $2, $3, $4, 'mock', $5, 250.00, 'captured'),
         ($6, $7, $8, $9, 'mock', $10, 300.00, 'captured')`,
      [
        payAId,
        businessAId,
        custAId,
        reqAId,
        `pay_rls_a_${runSuffix}`,
        payBId,
        businessBId,
        custBId,
        reqBId,
        `pay_rls_b_${runSuffix}`,
      ],
    );

    await pool.query(
      `INSERT INTO public.reminders (id, business_id, customer_id, reminder_type, scheduled_at, status)
       VALUES
         ($1, $2, $3, 'manual', now(), 'sent'),
         ($4, $5, $6, 'manual', now(), 'pending')`,
      [remAId, businessAId, custAId, remBId, businessBId, custBId],
    );

    await pool.query(
      `INSERT INTO public.reminder_logs (business_id, reminder_id, customer_id, status)
       VALUES ($1, $2, $3, 'sent'), ($4, $5, $6, 'sent')`,
      [businessAId, remAId, custAId, businessBId, remBId, custBId],
    );

    await pool.query(
      `INSERT INTO public.provider_webhook_events (
         provider, provider_event_id, event_type, signature_valid, processing_status, business_id
       )
       VALUES ('mock', $1, 'payment.captured', true, 'processed', $2)`,
      [`evt_rls_${runSuffix}`, businessAId],
    );

    // User A sees only Business A rows across all 7 member-readable tables
    const settingsRes = await userA.client.from('business_reminder_settings').select('business_id');
    expect(settingsRes.error).toBeNull();
    expect(settingsRes.data).toEqual([{ business_id: businessAId }]);

    const prefsRes = await userA.client.from('customer_reminder_preferences').select('business_id');
    expect(prefsRes.error).toBeNull();
    expect(prefsRes.data).toEqual([{ business_id: businessAId }]);

    const acctRes = await userA.client.from('merchant_payment_accounts').select('business_id');
    expect(acctRes.error).toBeNull();
    expect(acctRes.data).toEqual([{ business_id: businessAId }]);

    const reqRes = await userA.client.from('payment_requests').select('business_id');
    expect(reqRes.error).toBeNull();
    expect(reqRes.data).toEqual([{ business_id: businessAId }]);

    const payRes = await userA.client.from('payments').select('business_id');
    expect(payRes.error).toBeNull();
    expect(payRes.data).toEqual([{ business_id: businessAId }]);

    const remRes = await userA.client.from('reminders').select('business_id');
    expect(remRes.error).toBeNull();
    expect(remRes.data).toEqual([{ business_id: businessAId }]);

    const remLogRes = await userA.client.from('reminder_logs').select('business_id');
    expect(remLogRes.error).toBeNull();
    expect(remLogRes.data).toEqual([{ business_id: businessAId }]);

    // provider_webhook_events is service_role-only
    const webhookAuthRes = await userA.client.from('provider_webhook_events').select('*');
    expect(webhookAuthRes.data).toBeNull();
    expect(webhookAuthRes.error).not.toBeNull();

    // Anonymous access denied across new tables
    const anonRemRes = await anonClient.from('reminders').select('*');
    expect(anonRemRes.data).toBeNull();
    expect(anonRemRes.error).not.toBeNull();

    const anonPayRes = await anonClient.from('payments').select('*');
    expect(anonPayRes.data).toBeNull();
    expect(anonPayRes.error).not.toBeNull();

    // Direct writes blocked for authenticated users
    const directPaymentInsert = await userA.client.from('payments').insert({
      business_id: businessAId,
      customer_id: custAId,
      payment_request_id: reqAId,
      provider: 'mock',
      provider_payment_id: `forged_${runSuffix}`,
      amount: 100,
      status: 'captured',
    });
    expect(directPaymentInsert.error).not.toBeNull();
  });

  it('enforces tenant isolation and write protection on dairy tables', async () => {
    const dCustAId = crypto.randomUUID();
    const dCustBId = crypto.randomUUID();
    const dRateAId = crypto.randomUUID();
    const dRateBId = crypto.randomUUID();
    const dRecAId = crypto.randomUUID();
    const dRecBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.customers (id, business_id, name, name_normalized)
       VALUES ($1, $2, 'Dairy Farmer A', 'dairy farmer a'), ($3, $4, 'Dairy Farmer B', 'dairy farmer b')`,
      [dCustAId, businessAId, dCustBId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_dairy_settings (business_id, allow_multiple_entries_per_session)
       VALUES ($1, true), ($2, false)`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.milk_rates (id, business_id, rate, effective_from)
       VALUES ($1, $2, 60.00, '2026-12-01'), ($3, $4, 65.00, '2026-12-01')`,
      [dRateAId, businessAId, dRateBId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.milk_fat_snf_rates (business_id, min_fat, max_fat, rate, effective_from)
       VALUES ($1, 4.00, 5.00, 62.00, '2026-12-01'), ($2, 5.00, 6.00, 70.00, '2026-12-01')`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.milk_records (
         id, business_id, customer_id, record_date, session, quantity_litres, rate, total_amount, idempotency_key
       )
       VALUES
         ($1, $2, $3, '2026-12-10', 'morning', 10.00, 60.00, 600.00, $4),
         ($5, $6, $7, '2026-12-10', 'evening', 8.00, 65.00, 520.00, $8)`,
      [
        dRecAId,
        businessAId,
        dCustAId,
        `rls_m_a_${runSuffix}`,
        dRecBId,
        businessBId,
        dCustBId,
        `rls_m_b_${runSuffix}`,
      ],
    );

    const txAId = crypto.randomUUID();
    const txBId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO public.transactions (id, business_id, customer_id, transaction_type, amount, idempotency_key, created_by)
       VALUES
         ($1, $2, $3, 'PAYMENT', 600.00, $4, $9),
         ($5, $6, $7, 'PAYMENT', 520.00, $8, $10)`,
      [
        txAId,
        businessAId,
        dCustAId,
        `rls_tx_a_${runSuffix}`,
        txBId,
        businessBId,
        dCustBId,
        `rls_tx_b_${runSuffix}`,
        userA.id,
        userB.id,
      ],
    );

    await pool.query(
      `INSERT INTO public.settlements (
         business_id, customer_id, period_start, period_end,
         total_milk_amount, advances, deductions, net_payable,
         idempotency_key, milk_ledger_transaction_id
       )
       VALUES
         ($1, $2, '2026-12-01', '2026-12-15', 600.00, 0, 0, 600.00, $3, $4),
         ($5, $6, '2026-12-01', '2026-12-15', 520.00, 0, 0, 520.00, $7, $8)`,
      [
        businessAId,
        dCustAId,
        `rls_st_a_${runSuffix}`,
        txAId,
        businessBId,
        dCustBId,
        `rls_st_b_${runSuffix}`,
        txBId,
      ],
    );

    const dSettingsRes = await userA.client.from('business_dairy_settings').select('business_id');
    expect(dSettingsRes.error).toBeNull();
    expect(dSettingsRes.data).toEqual([{ business_id: businessAId }]);

    const dRatesRes = await userA.client.from('milk_rates').select('business_id');
    expect(dRatesRes.error).toBeNull();
    expect(dRatesRes.data).toEqual([{ business_id: businessAId }]);

    const dChartRes = await userA.client.from('milk_fat_snf_rates').select('business_id');
    expect(dChartRes.error).toBeNull();
    expect(dChartRes.data).toEqual([{ business_id: businessAId }]);

    const dRecRes = await userA.client.from('milk_records').select('business_id');
    expect(dRecRes.error).toBeNull();
    expect(dRecRes.data).toEqual([{ business_id: businessAId }]);

    const dSettleRes = await userA.client.from('settlements').select('business_id');
    expect(dSettleRes.error).toBeNull();
    expect(dSettleRes.data).toEqual([{ business_id: businessAId }]);

    const anonMilkRes = await anonClient.from('milk_records').select('*');
    expect(anonMilkRes.data).toBeNull();
    expect(anonMilkRes.error).not.toBeNull();

    const directMilkInsert = await userA.client.from('milk_records').insert({
      business_id: businessAId,
      customer_id: dCustAId,
      record_date: '2026-12-11',
      session: 'morning',
      quantity_litres: 5,
      rate: 60,
      total_amount: 300,
      idempotency_key: `forged_milk_${runSuffix}`,
    });
    expect(directMilkInsert.error).not.toBeNull();
  });

  it('enforces tenant isolation and write protection on plans, subscriptions, and usage_counters', async () => {
    await pool.query(
      `INSERT INTO public.subscriptions (business_id, plan_id, status, expires_at)
       VALUES
         ($1, 'trial', 'trialing', now() + interval '14 days'),
         ($2, 'starter', 'active', now() + interval '30 days')
       ON CONFLICT (business_id) DO NOTHING`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.usage_counters (business_id, period_month, whatsapp_messages_count, ai_requests_count)
       VALUES ($1, '2026-12', 12, 8), ($2, '2026-12', 44, 30)
       ON CONFLICT (business_id, period_month) DO NOTHING`,
      [businessAId, businessBId],
    );

    const plansRes = await userA.client.from('plans').select('id');
    expect(plansRes.error).toBeNull();
    expect((plansRes.data ?? []).length).toBeGreaterThanOrEqual(4);

    const subsRes = await userA.client.from('subscriptions').select('business_id');
    expect(subsRes.error).toBeNull();
    expect(subsRes.data).toEqual([{ business_id: businessAId }]);

    const usageRes = await userA.client.from('usage_counters').select('business_id');
    expect(usageRes.error).toBeNull();
    expect(usageRes.data).toEqual([{ business_id: businessAId }]);

    const anonSubs = await anonClient.from('subscriptions').select('*');
    expect(anonSubs.data).toBeNull();
    expect(anonSubs.error).not.toBeNull();

    const directSubInsert = await userA.client.from('subscriptions').upsert({
      business_id: businessAId,
      plan_id: 'growth',
      status: 'active',
      expires_at: '2027-01-01T00:00:00Z',
    });
    expect(directSubInsert.error).not.toBeNull();
  });
});
