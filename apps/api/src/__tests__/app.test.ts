import type { Pool } from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiErrorSchema, HealthResponseSchema } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv, type ApiEnv } from '../config/env.js';
import { checkDbConnection, resolveDbSslConfig } from '../db/pool.js';
import { isWebhookPath } from '../middleware/rawBody.js';

function createTestEnv(overrides: Record<string, string> = {}): ApiEnv {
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
    ...overrides,
  });
}

describe('API app foundation', () => {
  it('GET /health returns 200 and valid HealthResponseSchema when DB is connected', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 3.5 }),
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    const parsed = HealthResponseSchema.parse(response.body);
    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('hisabai-api');
    expect(parsed.version).toBe('0.1.0');
    expect(parsed.db.connected).toBe(true);
    expect(parsed.db.latencyMs).toBe(3.5);
  });

  it('GET /health returns 503 when DB check fails', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({
        connected: false,
        latencyMs: 12,
        error: 'Database connectivity check failed',
      }),
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    const parsed = HealthResponseSchema.parse(response.body);
    expect(parsed.status).toBe('error');
    expect(parsed.db.connected).toBe(false);
  });

  it('echoes valid X-Request-Id and generates UUID when omitted or invalid', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const echoed = await request(app).get('/health').set('X-Request-Id', 'req-123_abc');
    expect(echoed.headers['x-request-id']).toBe('req-123_abc');

    const generatedWhenMissing = await request(app).get('/health');
    expect(generatedWhenMissing.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const generatedWhenInvalid = await request(app)
      .get('/health')
      .set('X-Request-Id', 'invalid id with spaces!');
    expect(generatedWhenInvalid.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('sets helmet security headers', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const response = await request(app).get('/health');

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBeDefined();
  });

  it('allows configured CORS origin and rejects disallowed origins with 403', async () => {
    const app = createApp({
      env: createTestEnv({ CORS_ALLOWED_ORIGINS: 'http://localhost:5173' }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const allowed = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const rejected = await request(app).get('/health').set('Origin', 'https://evil.example.com');
    expect(rejected.status).toBe(403);
    const parsedError = ApiErrorSchema.parse(rejected.body);
    expect(parsedError.error.code).toBe('FORBIDDEN');
  });

  it('rate limits requests once RATE_LIMIT_MAX_REQUESTS is exceeded', async () => {
    const app = createApp({
      env: createTestEnv({ RATE_LIMIT_MAX_REQUESTS: '2', RATE_LIMIT_WINDOW_MS: '60000' }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
    });

    const first = await request(app).get('/health');
    const second = await request(app).get('/health');
    const third = await request(app).get('/health');

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);

    const parsedError = ApiErrorSchema.parse(third.body);
    expect(parsedError.error.code).toBe('RATE_LIMITED');
    expect(parsedError.error.requestId).toBeDefined();
  });

  it('trusts single reverse-proxy X-Forwarded-For and skips global limiter on webhook routes', async () => {
    const app = createApp({
      env: createTestEnv({ RATE_LIMIT_MAX_REQUESTS: '1', RATE_LIMIT_WINDOW_MS: '60000' }),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
      registerExtraRoutes(extraApp) {
        extraApp.post('/api/webhooks/ping', (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });

    // Different proxied clients get separate rate-limit buckets via trust proxy
    const clientA1 = await request(app).get('/health').set('X-Forwarded-For', '203.0.113.10');
    const clientB1 = await request(app).get('/health').set('X-Forwarded-For', '203.0.113.11');
    const clientA2 = await request(app).get('/health').set('X-Forwarded-For', '203.0.113.10');
    expect(clientA1.status).toBe(200);
    expect(clientB1.status).toBe(200);
    expect(clientA2.status).toBe(429);

    // Webhook routes bypass the low global rate limiter
    const wh1 = await request(app)
      .post('/api/webhooks/ping')
      .set('X-Forwarded-For', '198.51.100.1');
    const wh2 = await request(app)
      .post('/api/webhooks/ping')
      .set('X-Forwarded-For', '198.51.100.1');
    expect(wh1.status).toBe(200);
    expect(wh2.status).toBe(200);
  });

  it('captures rawBody strictly on webhook routes and handles empty webhook bodies', async () => {
    expect(isWebhookPath('/webhooks')).toBe(true);
    expect(isWebhookPath('/webhooks/whatsapp')).toBe(true);
    expect(isWebhookPath('/api/webhooks')).toBe(true);
    expect(isWebhookPath('/api/webhooks/test?hub.mode=subscribe')).toBe(true);
    expect(isWebhookPath('/webhooks-evil')).toBe(false);
    expect(isWebhookPath('/api/webhooks-evil')).toBe(false);
    expect(isWebhookPath('/health')).toBe(false);

    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
      registerExtraRoutes(extraApp) {
        extraApp.post('/api/webhooks/test', (req, res) => {
          res.json({
            hasRawBodyBuffer: Buffer.isBuffer(req.rawBody),
            rawBodyText: req.rawBody ? req.rawBody.toString('utf8') : null,
            body: req.body,
          });
        });

        extraApp.post('/webhooks/whatsapp', (req, res) => {
          res.json({
            hasRawBodyBuffer: Buffer.isBuffer(req.rawBody),
            rawBodyText: req.rawBody ? req.rawBody.toString('utf8') : null,
            body: req.body,
          });
        });

        extraApp.post('/webhooks-evil', (req, res) => {
          res.json({
            hasRawBody: req.rawBody !== undefined,
            body: req.body,
          });
        });

        extraApp.post('/api/non-webhook', (req, res) => {
          res.json({
            hasRawBody: req.rawBody !== undefined,
            body: req.body,
          });
        });
      },
    });

    const rawJsonPayload = '{"event":  "whatsapp.message",\n  "count": 1}';
    const apiWebhookRes = await request(app)
      .post('/api/webhooks/test')
      .set('Content-Type', 'application/json')
      .send(rawJsonPayload);
    expect(apiWebhookRes.status).toBe(200);
    expect(apiWebhookRes.body.hasRawBodyBuffer).toBe(true);
    expect(apiWebhookRes.body.rawBodyText).toBe(rawJsonPayload);
    expect(apiWebhookRes.body.body).toEqual({ event: 'whatsapp.message', count: 1 });

    const rootWebhookRes = await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .send('{"ping":true}');
    expect(rootWebhookRes.status).toBe(200);
    expect(rootWebhookRes.body.hasRawBodyBuffer).toBe(true);
    expect(rootWebhookRes.body.rawBodyText).toBe('{"ping":true}');

    const emptyWebhookRes = await request(app)
      .post('/api/webhooks/test')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '0');
    expect(emptyWebhookRes.status).toBe(200);
    expect(emptyWebhookRes.body.hasRawBodyBuffer).toBe(true);
    expect(emptyWebhookRes.body.rawBodyText).toBe('');

    const evilPrefixRes = await request(app)
      .post('/webhooks-evil')
      .set('Content-Type', 'application/json')
      .send({ ok: true });
    expect(evilPrefixRes.status).toBe(200);
    expect(evilPrefixRes.body.hasRawBody).toBe(false);

    const nonWebhookRes = await request(app)
      .post('/api/non-webhook')
      .set('Content-Type', 'application/json')
      .send({ ok: true });
    expect(nonWebhookRes.status).toBe(200);
    expect(nonWebhookRes.body.hasRawBody).toBe(false);
    expect(nonWebhookRes.body.body).toEqual({ ok: true });
  });

  it('returns 413 PAYLOAD_TOO_LARGE for JSON bodies over 1mb', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
      registerExtraRoutes(extraApp) {
        extraApp.post('/api/large', (req, res) => {
          res.json({ received: Boolean(req.body) });
        });
      },
    });

    const oversizedPayload = JSON.stringify({ data: 'x'.repeat(1_100_000) });
    const response = await request(app)
      .post('/api/large')
      .set('Content-Type', 'application/json')
      .send(oversizedPayload);

    expect(response.status).toBe(413);
    const parsedError = ApiErrorSchema.parse(response.body);
    expect(parsedError.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('handles 404, ZodError, malformed JSON, and 500 errors without leaking internals', async () => {
    const app = createApp({
      env: createTestEnv(),
      checkDb: async () => ({ connected: true, latencyMs: 1 }),
      registerExtraRoutes(extraApp) {
        extraApp.get('/api/zod-error', () => {
          z.object({ count: z.number() }).parse({ count: 'not-a-number' });
        });

        extraApp.post('/api/json-check', (req, res) => {
          res.json(req.body);
        });

        extraApp.get('/api/boom', () => {
          throw new Error('sensitive internal failure: db_password=12345');
        });
      },
    });

    const notFoundRes = await request(app).get('/does-not-exist');
    expect(notFoundRes.status).toBe(404);
    expect(ApiErrorSchema.parse(notFoundRes.body).error.code).toBe('NOT_FOUND');

    const zodRes = await request(app).get('/api/zod-error');
    expect(zodRes.status).toBe(400);
    expect(ApiErrorSchema.parse(zodRes.body).error.code).toBe('VALIDATION_ERROR');

    const badJsonRes = await request(app)
      .post('/api/json-check')
      .set('Content-Type', 'application/json')
      .send('{invalid');
    expect(badJsonRes.status).toBe(400);
    expect(ApiErrorSchema.parse(badJsonRes.body).error.code).toBe('VALIDATION_ERROR');

    const boomRes = await request(app).get('/api/boom');
    expect(boomRes.status).toBe(500);
    const boomPayload = ApiErrorSchema.parse(boomRes.body);
    expect(boomPayload.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(boomRes.body)).not.toContain('sensitive internal failure');
    expect(JSON.stringify(boomRes.body)).not.toContain('db_password');
  });

  it('checkDbConnection handles success and failure without leaking credentials', async () => {
    const okPool = {
      query: async () => ({ rows: [{ '?column?': 1 }] }),
    } as unknown as Pick<Pool, 'query'>;
    const okStatus = await checkDbConnection(okPool);
    expect(okStatus.connected).toBe(true);
    expect(okStatus.latencyMs).toBeGreaterThanOrEqual(0);

    const failPool = {
      query: async () => {
        throw new Error('connect ECONNREFUSED postgres:secretpass@127.0.0.1:54322');
      },
    } as unknown as Pick<Pool, 'query'>;
    const failStatus = await checkDbConnection(failPool);
    expect(failStatus.connected).toBe(false);
    expect(failStatus.error).toBe('Database connectivity check failed');
    expect(failStatus.error).not.toContain('secretpass');
  });

  it('resolveDbSslConfig disables SSL for local hosts and enables it for cloud Postgres', () => {
    expect(resolveDbSslConfig('postgresql://postgres:postgres@127.0.0.1:54322/postgres')).toBe(
      false,
    );
    expect(resolveDbSslConfig('postgresql://postgres:postgres@localhost:5432/postgres')).toBe(
      false,
    );
    expect(
      resolveDbSslConfig(
        'postgresql://postgres.ref:pass@aws-0-eu-west-1.pooler.supabase.com:5432/postgres',
      ),
    ).toEqual({ rejectUnauthorized: false });
    expect(
      resolveDbSslConfig(
        'postgresql://postgres.ref:pass@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=disable',
      ),
    ).toBe(false);
  });
});
