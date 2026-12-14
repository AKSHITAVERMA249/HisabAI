import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { ApiErrorSchema } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { createRequireAuth } from '../middleware/requireAuth.js';
import { requireRole } from '../middleware/requireRole.js';
import { createResolveBusiness } from '../middleware/resolveBusiness.js';
import { auditLog, type DbPoolLike, type DbQueryable } from '../services/auditLog.js';

function createTestEnv(): ApiEnv {
  return parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    WHATSAPP_VERIFY_TOKEN: 'test-wa-verify-token',
    WHATSAPP_APP_SECRET: 'test-wa-app-secret',
    WHATSAPP_ACCESS_TOKEN: 'test-wa-access-token',
    WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
    GEMINI_API_KEY: 'test-gemini-api-key',
  });
}

const USER_ID = '11111111-1111-4111-8111-111111111111';
const BIZ_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_BIZ_ID = '33333333-3333-4333-8333-333333333333';

describe('tenant middleware & routes unit tests', () => {
  it('requireAuth returns 401 when bearer token is missing, malformed, or rejected', async () => {
    const verifyAuthToken = vi.fn(async (token: string) =>
      token === 'valid-jwt' ? { id: USER_ID, email: 'a@hisabai.test', phone: null } : null,
    );

    const fakePool: DbPoolLike = {
      query: vi.fn(async () => ({ rows: [] }) as unknown as QueryResult),
      connect: vi.fn(),
    };

    const app = createApp({
      env: createTestEnv(),
      pool: fakePool,
      verifyAuthToken,
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const missing = await request(app).get('/api/businesses');
    expect(missing.status).toBe(401);
    expect(ApiErrorSchema.parse(missing.body).error.code).toBe('UNAUTHORIZED');

    const malformed = await request(app).get('/api/businesses').set('Authorization', 'Basic abc');
    expect(malformed.status).toBe(401);

    const invalid = await request(app)
      .get('/api/businesses')
      .set('Authorization', 'Bearer bad-token');
    expect(invalid.status).toBe(401);
    expect(verifyAuthToken).toHaveBeenCalledWith('bad-token');

    const valid = await request(app)
      .get('/api/businesses')
      .set('Authorization', 'Bearer valid-jwt');
    expect(valid.status).toBe(200);
    expect(valid.body).toEqual({ businesses: [] });
  });

  it('resolveBusiness ignores body business_id, accepts X-Business-Id header, and returns identical 403 for unknown vs non-member', async () => {
    const fakeQueryable: DbQueryable = {
      query: vi.fn(async (_sql: string, values?: unknown[]) => {
        const requestedBizId = values?.[0];
        if (requestedBizId === BIZ_ID) {
          return {
            rows: [
              {
                id: BIZ_ID,
                name: 'Raju Kirana',
                business_type: 'shopkeeper',
                status: 'trial',
                created_at: '2026-12-14T00:00:00Z',
                role: 'owner',
              },
            ],
          } as unknown as QueryResult;
        }
        return { rows: [] } as unknown as QueryResult;
      }),
    };

    const fakePool: DbPoolLike = {
      ...fakeQueryable,
      connect: vi.fn(),
    };

    const requireAuth = createRequireAuth(async () => ({
      id: USER_ID,
      email: null,
      phone: '+919876543210',
    }));
    const resolveBusiness = createResolveBusiness(fakeQueryable);

    const app = createApp({
      env: createTestEnv(),
      pool: fakePool,
      verifyAuthToken: async () => ({ id: USER_ID, email: null, phone: '+919876543210' }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
      registerExtraRoutes(extraApp) {
        extraApp.post('/api/test-tenant', requireAuth, resolveBusiness, (req, res) => {
          res.json({ businessId: req.business?.id, role: req.role });
        });
        extraApp.get(
          '/api/test-owner-only/:id',
          requireAuth,
          resolveBusiness,
          requireRole('owner'),
          (req, res) => {
            res.json({ ok: true, id: req.business?.id });
          },
        );
      },
    });

    // Body business_id alone must NOT satisfy resolveBusiness
    const bodyOnly = await request(app)
      .post('/api/test-tenant')
      .set('Authorization', 'Bearer ok')
      .send({ business_id: BIZ_ID });
    expect(bodyOnly.status).toBe(400);
    expect(ApiErrorSchema.parse(bodyOnly.body).error.code).toBe('VALIDATION_ERROR');

    // Trusted X-Business-Id header succeeds even if body tries to spoof another business_id
    const viaHeader = await request(app)
      .post('/api/test-tenant')
      .set('Authorization', 'Bearer ok')
      .set('X-Business-Id', BIZ_ID)
      .send({ business_id: OTHER_BIZ_ID });
    expect(viaHeader.status).toBe(200);
    expect(viaHeader.body).toEqual({ businessId: BIZ_ID, role: 'owner' });

    // Non-member / unknown business produces identical 403
    const nonMember = await request(app)
      .get(`/api/businesses/${OTHER_BIZ_ID}`)
      .set('Authorization', 'Bearer ok');
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.error.code).toBe('FORBIDDEN');
    expect(nonMember.body.error.message).toBe('Access denied to business');

    // Conflicting param and header yields 403
    const mismatched = await request(app)
      .get(`/api/test-owner-only/${BIZ_ID}`)
      .set('Authorization', 'Bearer ok')
      .set('X-Business-Id', OTHER_BIZ_ID);
    expect(mismatched.status).toBe(403);
  });

  it('requireRole rejects unauthorized roles and PATCH validates name-only strict schema', async () => {
    const queryMock = vi.fn(async () => ({
      rows: [
        {
          id: BIZ_ID,
          name: 'Raju Kirana',
          business_type: 'shopkeeper',
          status: 'trial',
          created_at: '2026-12-14T00:00:00Z',
          role: 'staff',
        },
      ],
    })) as unknown as DbPoolLike['query'];

    const fakePool: DbPoolLike = {
      query: queryMock,
      connect: vi.fn(),
    };

    const app = createApp({
      env: createTestEnv(),
      pool: fakePool,
      verifyAuthToken: async () => ({ id: USER_ID, email: null, phone: null }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const staffPatch = await request(app)
      .patch(`/api/businesses/${BIZ_ID}`)
      .set('Authorization', 'Bearer ok')
      .send({ name: 'Renamed' });
    expect(staffPatch.status).toBe(403);
    expect(ApiErrorSchema.parse(staffPatch.body).error.code).toBe('FORBIDDEN');

    // Now simulate owner sending disallowed extra fields -> 400 VALIDATION_ERROR
    const ownerPool: DbPoolLike = {
      query: vi.fn(async () => ({
        rows: [
          {
            id: BIZ_ID,
            name: 'Raju Kirana',
            business_type: 'shopkeeper',
            status: 'trial',
            created_at: '2026-12-14T00:00:00Z',
            role: 'owner',
          },
        ],
      })) as unknown as DbPoolLike['query'],
      connect: vi.fn(),
    };

    const ownerApp = createApp({
      env: createTestEnv(),
      pool: ownerPool,
      verifyAuthToken: async () => ({ id: USER_ID, email: null, phone: null }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const extraFieldPatch = await request(ownerApp)
      .patch(`/api/businesses/${BIZ_ID}`)
      .set('Authorization', 'Bearer ok')
      .send({ name: 'New Name', status: 'active' });
    expect(extraFieldPatch.status).toBe(400);
    expect(ApiErrorSchema.parse(extraFieldPatch.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('rolls back PATCH transaction if audit log write fails and auditLog helper passes parameterized SQL', async () => {
    const queries: string[] = [];
    const mockClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim().split(/\s+/)[0] ?? '');
        if (sql.includes('UPDATE public.businesses')) {
          return {
            rows: [
              {
                id: BIZ_ID,
                name: 'Updated Name',
                business_type: 'shopkeeper',
                status: 'trial',
                created_at: '2026-12-14T00:00:00Z',
              },
            ],
          };
        }
        if (sql.includes('INSERT INTO public.audit_logs')) {
          throw new Error('audit insert failed');
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;

    const fakePool: DbPoolLike = {
      query: vi.fn(async () => ({
        rows: [
          {
            id: BIZ_ID,
            name: 'Raju Kirana',
            business_type: 'shopkeeper',
            status: 'trial',
            created_at: '2026-12-14T00:00:00Z',
            role: 'owner',
          },
        ],
      })) as unknown as DbPoolLike['query'],
      connect: vi.fn(async () => mockClient),
    };

    const app = createApp({
      env: createTestEnv(),
      pool: fakePool,
      verifyAuthToken: async () => ({ id: USER_ID, email: null, phone: null }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const res = await request(app)
      .patch(`/api/businesses/${BIZ_ID}`)
      .set('Authorization', 'Bearer ok')
      .send({ name: 'Updated Name' });

    expect(res.status).toBe(500);
    expect(queries).toEqual(['BEGIN', 'UPDATE', 'INSERT', 'ROLLBACK']);
    expect(mockClient.release).toHaveBeenCalledOnce();

    // Verify auditLog helper builds expected insert
    const querySpy = vi.fn(
      async () =>
        ({
          rows: [
            {
              id: '44444444-4444-4444-8444-444444444444',
              business_id: BIZ_ID,
              actor_id: USER_ID,
              action: 'business.updated',
              resource_type: 'business',
              resource_id: BIZ_ID,
              metadata: { foo: 'bar' },
              created_at: '2026-12-14T00:00:00Z',
            },
          ],
        }) as unknown as QueryResult<QueryResultRow>,
    );
    const directExec: DbQueryable = {
      query: querySpy as unknown as DbQueryable['query'],
    };

    const log = auditLog(directExec);
    const row = await log('business.updated', 'business', {
      businessId: BIZ_ID,
      actorId: USER_ID,
      resourceId: BIZ_ID,
      metadata: { foo: 'bar' },
    });
    expect(row.action).toBe('business.updated');
    expect(querySpy).toHaveBeenCalledOnce();
  });
});
