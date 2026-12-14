import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessDetailResponseSchema,
  BusinessesListResponseSchema,
  MeResponseSchema,
} from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { checkDbConnection, createDbPool } from '../db/pool.js';
import { createSupabaseAdminClient } from '../lib/supabase.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

const TEST_PASSWORD = 'HisabAI-API-Test-Password-2026!';

async function createUserAndAccessToken(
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
    throw new Error(`Failed creating API test user: ${createError?.message ?? 'unknown'}`);
  }

  const client = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  const { data: signedIn, error: signInError } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  if (signInError || !signedIn.session) {
    throw new Error(`Failed signing in API test user: ${signInError?.message ?? 'unknown'}`);
  }

  return {
    id: created.user.id,
    accessToken: signedIn.session.access_token,
  };
}

describe('Tenant API endpoints live Supabase integration', () => {
  let env: ApiEnv;
  let pool: Pool;
  let app: Express;

  let userA: { id: string; accessToken: string };
  let userB: { id: string; accessToken: string };
  let userCStaff: { id: string; accessToken: string };
  let userEInvited: { id: string; accessToken: string };

  let businessA1Id: string;
  let businessA2Id: string;
  let businessBId: string;

  beforeAll(async () => {
    env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
    });

    pool = createDbPool(env);
    const supabaseAdmin = createSupabaseAdminClient(env);
    app = createApp({
      env,
      pool,
      checkDb: () => checkDbConnection(pool),
    });

    const suffix = crypto.randomBytes(4).toString('hex');
    const basePhone = BigInt(`9192${Math.floor(10000000 + Math.random() * 89999999)}`);

    userA = await createUserAndAccessToken(env, supabaseAdmin, `api-a-${suffix}@hisabai.test`);
    userB = await createUserAndAccessToken(env, supabaseAdmin, `api-b-${suffix}@hisabai.test`);
    userCStaff = await createUserAndAccessToken(env, supabaseAdmin, `api-c-${suffix}@hisabai.test`);
    userEInvited = await createUserAndAccessToken(
      env,
      supabaseAdmin,
      `api-e-${suffix}@hisabai.test`,
    );

    businessA1Id = crypto.randomUUID();
    businessA2Id = crypto.randomUUID();
    businessBId = crypto.randomUUID();

    await pool.query(
      `INSERT INTO public.users_profile (id, phone_e164, name, language)
       VALUES
         ($1, $2, 'Asha Devi', 'hinglish'),
         ($3, $4, 'Babu Lal', 'hindi'),
         ($5, $6, 'Chotu Staff', 'hinglish')`,
      [
        userA.id,
        `+${(basePhone + 1n).toString()}`,
        userB.id,
        `+${(basePhone + 2n).toString()}`,
        userCStaff.id,
        `+${(basePhone + 3n).toString()}`,
      ],
    );

    await pool.query(
      `INSERT INTO public.businesses (id, name, business_type, status)
       VALUES
         ($1, 'Asha Kirana', 'shopkeeper', 'trial'),
         ($2, 'Asha Dairy', 'dairy', 'active'),
         ($3, 'Babu Dairy', 'dairy', 'trial')`,
      [businessA1Id, businessA2Id, businessBId],
    );

    await pool.query(
      `INSERT INTO public.business_members (business_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($3, $2, 'manager', 'active'),
         ($1, $4, 'staff', 'active'),
         ($1, $5, 'staff', 'invited'),
         ($6, $7, 'owner', 'active')`,
      [businessA1Id, userA.id, businessA2Id, userCStaff.id, userEInvited.id, businessBId, userB.id],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('user with 2 businesses sees both and only theirs via GET /api/me and GET /api/businesses', async () => {
    const meRes = await request(app)
      .get('/api/me')
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(meRes.status).toBe(200);
    const parsedMe = MeResponseSchema.parse(meRes.body);
    expect(parsedMe.user.id).toBe(userA.id);
    expect(parsedMe.profile?.name).toBe('Asha Devi');
    expect(parsedMe.memberships.map((m) => m.business.id).sort()).toEqual(
      [businessA1Id, businessA2Id].sort(),
    );

    const bizRes = await request(app)
      .get('/api/businesses')
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(bizRes.status).toBe(200);
    const parsedBiz = BusinessesListResponseSchema.parse(bizRes.body);
    expect(parsedBiz.businesses.map((b) => b.id).sort()).toEqual(
      [businessA1Id, businessA2Id].sort(),
    );
    expect(parsedBiz.businesses.find((b) => b.id === businessBId)).toBeUndefined();
  });

  it('returns identical 403 for foreign business id, non-existent business id, and invited-only membership', async () => {
    const foreignRes = await request(app)
      .get(`/api/businesses/${businessBId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(foreignRes.status).toBe(403);

    const nonExistentRes = await request(app)
      .get(`/api/businesses/${crypto.randomUUID()}`)
      .set('Authorization', `Bearer ${userA.accessToken}`);
    expect(nonExistentRes.status).toBe(403);

    expect(foreignRes.body.error.code).toBe(nonExistentRes.body.error.code);
    expect(foreignRes.body.error.message).toBe(nonExistentRes.body.error.message);

    const invitedRes = await request(app)
      .get(`/api/businesses/${businessA1Id}`)
      .set('Authorization', `Bearer ${userEInvited.accessToken}`);
    expect(invitedRes.status).toBe(403);
  });

  it('denies PATCH /api/businesses/:id for staff and manager, and allows owner PATCH with audit_logs row', async () => {
    const staffRes = await request(app)
      .patch(`/api/businesses/${businessA1Id}`)
      .set('Authorization', `Bearer ${userCStaff.accessToken}`)
      .send({ name: 'Staff Rename Attempt' });
    expect(staffRes.status).toBe(403);

    const managerRes = await request(app)
      .patch(`/api/businesses/${businessA2Id}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Manager Rename Attempt' });
    expect(managerRes.status).toBe(403);

    const ownerRes = await request(app)
      .patch(`/api/businesses/${businessA1Id}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ name: 'Asha Kirana & General Store' });
    expect(ownerRes.status).toBe(200);
    const parsedOwner = BusinessDetailResponseSchema.parse(ownerRes.body);
    expect(parsedOwner.business.name).toBe('Asha Kirana & General Store');
    expect(parsedOwner.role).toBe('owner');

    const auditResult = await pool.query<{
      actor_id: string;
      action: string;
      resource_type: string;
      resource_id: string;
      metadata: { previousName?: string; newName?: string };
    }>(
      `SELECT actor_id, action, resource_type, resource_id, metadata
       FROM public.audit_logs
       WHERE business_id = $1
         AND action = 'business.updated'
       ORDER BY created_at DESC
       LIMIT 1`,
      [businessA1Id],
    );

    expect(auditResult.rows[0]).toEqual({
      actor_id: userA.id,
      action: 'business.updated',
      resource_type: 'business',
      resource_id: businessA1Id,
      metadata: {
        previousName: 'Asha Kirana',
        newName: 'Asha Kirana & General Store',
      },
    });
  });
});
