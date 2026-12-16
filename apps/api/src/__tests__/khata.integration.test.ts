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

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-Khata-Test-Password-2026!';

async function createAuthUserAndToken(
  env: ApiEnv,
  supabaseAdmin: SupabaseClient,
  email: string,
): Promise<{ id: string; accessToken: string }> {
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
  });
  if (createError || !created.user) {
    throw new Error(`Failed creating khata test user: ${createError?.message ?? 'unknown'}`);
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  const { data: signedIn, error: signInError } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  if (signInError || !signedIn.session) {
    throw new Error(`Failed signing in khata test user: ${signInError?.message ?? 'unknown'}`);
  }

  return { id: created.user.id, accessToken: signedIn.session.access_token };
}

describe('Core khata engine live Supabase integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let app: Express;

  let ownerA: { id: string; accessToken: string };
  let staffA: { id: string; accessToken: string };
  let managerA: { id: string; accessToken: string };
  let ownerB: { id: string; accessToken: string };

  let businessAId: string;
  let businessBId: string;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_MAX_REQUESTS: '500',
    });

    pool = createDbPool(env);
    const supabaseAdmin = createSupabaseAdminClient(env);
    app = createApp({
      env,
      pool,
      checkDb: () => checkDbConnection(pool),
    });

    const suffix = crypto.randomBytes(4).toString('hex');
    const basePhone = BigInt(`9193${Math.floor(10000000 + Math.random() * 89999999)}`);

    ownerA = await createAuthUserAndToken(env, supabaseAdmin, `khata-oa-${suffix}@hisabai.test`);
    staffA = await createAuthUserAndToken(env, supabaseAdmin, `khata-sa-${suffix}@hisabai.test`);
    managerA = await createAuthUserAndToken(env, supabaseAdmin, `khata-ma-${suffix}@hisabai.test`);
    ownerB = await createAuthUserAndToken(env, supabaseAdmin, `khata-ob-${suffix}@hisabai.test`);

    businessAId = crypto.randomUUID();
    businessBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Owner A', 'hinglish'),
         ($3, $4, 'Staff A', 'hinglish'),
         ($5, $6, 'Manager A', 'hinglish'),
         ($7, $8, 'Owner B', 'hinglish')`,
      [
        ownerA.id,
        `+${(basePhone + 1n).toString()}`,
        staffA.id,
        `+${(basePhone + 2n).toString()}`,
        managerA.id,
        `+${(basePhone + 3n).toString()}`,
        ownerB.id,
        `+${(basePhone + 4n).toString()}`,
      ],
    );

    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Khata Kirana A', 'shopkeeper', 'trial'),
         ($2, 'Khata Kirana B', 'shopkeeper', 'trial')`,
      [businessAId, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'staff', 'active'),
         ($1, $4, 'manager', 'active'),
         ($5, $6, 'owner', 'active')`,
      [businessAId, ownerA.id, staffA.id, managerA.id, businessBId, ownerB.id],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('computes balance 200.00 after credit 500 then payment 300, honors idempotency_key, and enforces append-only ledger_entries', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Mohan Lal', phone: '9876543210' });

    expect(custRes.status).toBe(201);
    const customerId = custRes.body.customer.id as string;

    const creditRes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: 500,
        description: 'Atta aur chawal',
        idempotency_key: `credit-${customerId}`,
      });
    expect(creditRes.status).toBe(201);
    expect(creditRes.body.balance).toBe('500.00');

    // Duplicate idempotency_key -> returns original result and creates only one row
    const duplicateCredit = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: 500,
        description: 'Atta aur chawal',
        idempotency_key: `credit-${customerId}`,
      });
    expect(duplicateCredit.status).toBe(200);
    expect(duplicateCredit.body.deduplicated).toBe(true);
    expect(duplicateCredit.body.transaction.id).toBe(creditRes.body.transaction.id);
    expect(duplicateCredit.body.balance).toBe('500.00');

    const txCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.transactions WHERE business_id = $1 AND idempotency_key = $2`,
      [businessAId, `credit-${customerId}`],
    );
    expect(Number(txCount.rows[0]?.count)).toBe(1);

    const paymentRes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'PAYMENT',
        amount: '300.00',
        description: 'Cash payment',
        idempotency_key: `pay-${customerId}`,
      });
    expect(paymentRes.status).toBe(201);
    expect(paymentRes.body.balance).toBe('200.00');

    // Verify customer_balances DB view & statement endpoint
    const ledgerRes = await request(app)
      .get(`/api/ledger/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.current_balance).toBe('200.00');
    expect(ledgerRes.body.entries.length).toBe(2);

    // Attempt to UPDATE or DELETE ledger_entries row fails at DB level
    const entryId = creditRes.body.ledgerEntry.id as string;
    await expect(
      pool.query(`UPDATE public.ledger_entries SET amount = 999 WHERE id = $1`, [entryId]),
    ).rejects.toThrow(/append-only/i);
    await expect(
      pool.query(`DELETE FROM public.ledger_entries WHERE id = $1`, [entryId]),
    ).rejects.toThrow(/append-only/i);
  });

  it('rejects staff ADJUSTMENT, validates limits & decimals, and writes audit_logs for manager/owner adjustments & archive', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Sita Devi' });
    const customerId = custRes.body.customer.id as string;

    // Max transaction limit (> ₹10,00,000) and > 2 decimals rejected
    const overLimit = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: 1000001,
        idempotency_key: `over-${customerId}`,
      });
    expect(overLimit.status).toBe(400);

    const tooManyDecimals = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: '10.123',
        idempotency_key: `dec-${customerId}`,
      });
    expect(tooManyDecimals.status).toBe(400);

    // Staff cannot create ADJUSTMENT
    const staffAdj = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'ADJUSTMENT',
        amount: '50.00',
        description: 'Staff attempt',
        idempotency_key: `adj-staff-${customerId}`,
      });
    expect(staffAdj.status).toBe(403);

    // Manager ADJUSTMENT succeeds and writes audit_logs
    const mgrAdj = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${managerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'ADJUSTMENT',
        amount: '75.00',
        description: 'Opening balance adjustment',
        idempotency_key: `adj-mgr-${customerId}`,
      });
    expect(mgrAdj.status).toBe(201);
    expect(mgrAdj.body.balance).toBe('75.00');

    // Archiving with non-zero balance is blocked unless owner confirms
    const blockedArchive = await request(app)
      .patch(`/api/customers/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ archived: true });
    expect(blockedArchive.status).toBe(409);

    const confirmedArchive = await request(app)
      .patch(`/api/customers/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ archived: true, confirm_non_zero_balance: true });
    expect(confirmedArchive.status).toBe(200);
    expect(confirmedArchive.body.customer.archived_at).not.toBeNull();

    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM public.audit_logs
       WHERE business_id = $1
         AND resource_id IN ($2, $3)
       ORDER BY created_at ASC`,
      [businessAId, mgrAdj.body.transaction.id, customerId],
    );
    expect(auditRes.rows.map((r) => r.action)).toEqual(['ledger.adjusted', 'customer.archived']);
  });

  it('returns all matching customers when searching ambiguous "Ramesh" names', async () => {
    await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Ramesh Kumar' });

    await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Ramesh Ji Yadav' });

    const searchRes = await request(app)
      .get('/api/customers')
      .query({ q: 'Ramesh ji' })
      .set('Authorization', `Bearer ${staffA.accessToken}`)
      .set('X-Business-Id', businessAId);

    expect(searchRes.status).toBe(200);
    const names = (searchRes.body.customers as Array<{ name: string }>).map((c) => c.name);
    expect(names).toContain('Ramesh Kumar');
    expect(names).toContain('Ramesh Ji Yadav');
    expect(names.length).toBeGreaterThanOrEqual(2);
  });

  it('preserves customer search ranking, fuzzy matches, phone matches, and balance pagination', async () => {
    const customers = request(app);
    const create = async (name: string, phone?: string) => {
      const res = await customers
        .post('/api/customers')
        .set('Authorization', `Bearer ${ownerA.accessToken}`)
        .set('X-Business-Id', businessAId)
        .send({ name, phone });
      expect(res.status).toBe(201);
      return res.body.customer.id as string;
    };
    const prefix = await create('Narinder Kumar');
    const exact = await create('Narinder Ji', '+919876023458');
    await create('Asha');
    const credit = await customers
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        transaction_type: 'CREDIT',
        customer_id: prefix,
        amount: '20.00',
        idempotency_key: `search-balance-${prefix}`,
      });
    expect(credit.status).toBe(201);

    const search = async (query: Record<string, string | number>) => {
      const res = await customers
        .get('/api/customers')
        .query(query)
        .set('Authorization', `Bearer ${staffA.accessToken}`)
        .set('X-Business-Id', businessAId);
      expect(res.status).toBe(200);
      return res.body;
    };
    expect(await search({ q: 'Narinder', limit: 1 })).toMatchObject({
      customers: [{ id: exact }],
      total: 2,
    });
    expect(await search({ q: 'Narinder', limit: 1, offset: 1 })).toMatchObject({
      customers: [{ id: prefix, balance: '20.00' }],
      total: 2,
    });
    expect(await search({ q: 'Narindar kumr', filter: 'due' })).toMatchObject({
      customers: [{ id: prefix, balance: '20.00' }],
      total: 1,
    });
    expect(await search({ q: '602-345' })).toMatchObject({
      customers: [{ id: exact }],
      total: 1,
    });
  });

  it('supports single same-business REVERSAL, blocks double-reversal and cross-tenant reversal, and rejects cross-business composite FKs at DB level', async () => {
    const custARes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Reversal Customer A' });
    const custAId = custARes.body.customer.id as string;

    const custBRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId)
      .send({ name: 'Customer B' });
    const custBId = custBRes.body.customer.id as string;

    const creditARes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: custAId,
        transaction_type: 'CREDIT',
        amount: '420.00',
        idempotency_key: `rev-target-${custAId}`,
      });
    const txAId = creditARes.body.transaction.id as string;

    // Cross-tenant reversal attempt from Business B fails
    const crossTenantReverse = await request(app)
      .post(`/api/transactions/${txAId}/reverse`)
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId)
      .send({ idempotency_key: `cross-rev-${txAId}`, reason: 'Cross tenant probe' });
    expect(crossTenantReverse.status).toBe(404);

    // Valid same-business reversal
    const reverseRes = await request(app)
      .post(`/api/transactions/${txAId}/reverse`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ idempotency_key: `rev-1-${txAId}`, reason: 'Wrong amount' });
    expect(reverseRes.status).toBe(201);
    expect(reverseRes.body.transaction.transaction_type).toBe('REVERSAL');
    expect(reverseRes.body.transaction.reverses_transaction_id).toBe(txAId);
    expect(reverseRes.body.ledgerEntry.amount).toBe('-420.00');
    expect(reverseRes.body.balance).toBe('0.00');

    // Double reversal with a new idempotency_key fails with 409 CONFLICT
    const doubleReverse = await request(app)
      .post(`/api/transactions/${txAId}/reverse`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ idempotency_key: `rev-2-${txAId}`, reason: 'Duplicate attempt' });
    expect(doubleReverse.status).toBe(409);

    // Composite FK direct SQL check: Business A transaction referencing Business B customer must fail
    await expect(
      pool.query(
        `INSERT INTO public.transactions (
           business_id, customer_id, transaction_type, amount, idempotency_key, created_by
         )
         VALUES ($1, $2, 'CREDIT', 100.00, $3, $4)`,
        [businessAId, custBId, `fk-bad-${crypto.randomUUID()}`, ownerA.id],
      ),
    ).rejects.toThrow(/foreign key/i);

    // Composite FK direct SQL check: Business B ledger_entry referencing Business A transaction must fail
    await expect(
      pool.query(
        `INSERT INTO public.ledger_entries (
           business_id, customer_id, transaction_id, entry_type, amount
         )
         VALUES ($1, $2, $3, 'CREDIT', 100.00)`,
        [businessBId, custBId, txAId],
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it('buckets daily summary and SALE semantics strictly by Asia/Kolkata (midnight IST boundary)', async () => {
    const custBRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId)
      .send({ name: 'IST Customer' });
    const custBId = custBRes.body.customer.id as string;

    // Insert a SALE at 2026-11-14T18:15:00Z (= 2026-11-14 23:45 IST)
    // and a CREDIT at 2026-11-14T18:45:00Z (= 2026-11-15 00:15 IST; still Nov 14 in UTC!)
    await pool.query(
      `INSERT INTO public.transactions (
         business_id, customer_id, transaction_type, amount, idempotency_key, created_by, created_at
       )
       VALUES
         ($1, NULL, 'SALE', 150.00, $3, $4, '2026-11-14T18:15:00.000Z'),
         ($1, $2, 'CREDIT', 250.00, $5, $4, '2026-11-14T18:45:00.000Z')`,
      [
        businessBId,
        custBId,
        `ist-sale-${crypto.randomUUID()}`,
        ownerB.id,
        `ist-credit-${crypto.randomUUID()}`,
      ],
    );

    // Record a real cash SALE via API (no ledger delta)
    const saleRes = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId)
      .send({
        customer_id: custBId,
        transaction_type: 'SALE',
        amount: '90.00',
        description: 'Cash counter sale',
        idempotency_key: `cash-sale-${custBId}`,
      });
    expect(saleRes.status).toBe(201);
    expect(saleRes.body.ledgerEntry).toBeNull();
    expect(saleRes.body.balance).toBe('0.00');

    const nov14Ist = await request(app)
      .get('/api/reports/daily')
      .query({ date: '2026-11-14' })
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId);
    expect(nov14Ist.status).toBe(200);
    expect(nov14Ist.body.timezone).toBe('Asia/Kolkata');
    expect(nov14Ist.body.total_sales).toBe('150.00');
    expect(nov14Ist.body.credit_added).toBe('0.00');

    const nov15Ist = await request(app)
      .get('/api/reports/daily')
      .query({ date: '2026-11-15' })
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId);
    expect(nov15Ist.status).toBe(200);
    expect(nov15Ist.body.credit_added).toBe('250.00');
    expect(nov15Ist.body.total_sales).toBe('0.00');

    // Today's default summary includes the live 90.00 cash SALE
    const todaySummary = await request(app)
      .get('/api/reports/daily')
      .set('Authorization', `Bearer ${ownerB.accessToken}`)
      .set('X-Business-Id', businessBId);
    expect(todaySummary.status).toBe(200);
    expect(todaySummary.body.total_sales).toBe('90.00');
  });

  it('keeps customer balance exact across 20 parallel payments', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({ name: 'Concurrency Customer' });
    const customerId = custRes.body.customer.id as string;

    const initCredit = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId)
      .send({
        customer_id: customerId,
        transaction_type: 'CREDIT',
        amount: '2000.00',
        idempotency_key: `conc-credit-${customerId}`,
      });
    expect(initCredit.status).toBe(201);

    const paymentPromises = Array.from({ length: 20 }, (_, index) =>
      request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${staffA.accessToken}`)
        .set('X-Business-Id', businessAId)
        .send({
          customer_id: customerId,
          transaction_type: 'PAYMENT',
          amount: '50.00',
          idempotency_key: `conc-pay-${customerId}-${index}`,
        }),
    );

    const results = await Promise.all(paymentPromises);
    for (const res of results) {
      expect(res.status).toBe(201);
    }

    const finalCust = await request(app)
      .get(`/api/customers/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId);
    expect(finalCust.status).toBe(200);
    expect(finalCust.body.customer.balance).toBe('1000.00');

    const ledgerRes = await request(app)
      .get(`/api/ledger/${customerId}`)
      .set('Authorization', `Bearer ${ownerA.accessToken}`)
      .set('X-Business-Id', businessAId);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.entries.length).toBe(21);
  });
});
