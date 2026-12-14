import pg, { type Pool } from 'pg';
import type { DbStatus } from '@hisabai/shared';
import type { ApiEnv } from '../config/env.js';

const { Pool: PgPool } = pg;

export function createDbPool(env: Pick<ApiEnv, 'DATABASE_URL'>): Pool {
  return new PgPool({
    connectionString: env.DATABASE_URL,
    max: 5,
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 10000,
  });
}

export async function checkDbConnection(pool: Pick<Pool, 'query'>): Promise<DbStatus> {
  const start = performance.now();
  try {
    await pool.query('SELECT 1');
    const latencyMs = Math.max(0, Math.round((performance.now() - start) * 100) / 100);
    return {
      connected: true,
      latencyMs,
    };
  } catch {
    const latencyMs = Math.max(0, Math.round((performance.now() - start) * 100) / 100);
    return {
      connected: false,
      latencyMs,
      error: 'Database connectivity check failed',
    };
  }
}
