import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { HealthResponseSchema } from '@hisabai/shared';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { checkDbConnection, createDbPool } from '../db/pool.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({
  path: path.resolve(currentDir, '../../.env'),
  quiet: true,
} as Parameters<typeof dotenv.config>[0]);

describe('GET /health live Supabase integration', () => {
  let pool: Pool | undefined;

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('returns HTTP 200 with live DB connectivity status from local Supabase Postgres', async () => {
    const env = parseEnv({
      ...process.env,
      LOG_LEVEL: 'silent',
    });

    pool = createDbPool(env);
    const app = createApp({
      env,
      checkDb: () => checkDbConnection(pool!),
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    const parsed = HealthResponseSchema.parse(response.body);
    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('hisabai-api');
    expect(parsed.db.connected).toBe(true);
    expect(parsed.db.latencyMs).toBeGreaterThanOrEqual(0);
  });
});
