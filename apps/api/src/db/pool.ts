import pg, { type Pool } from 'pg';
import type { DbStatus } from '@hisabai/shared';
import type { ApiEnv } from '../config/env.js';

const { Pool: PgPool } = pg;

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

export function resolveDbSslConfig(databaseUrl: string): false | { rejectUnauthorized: false } {
  try {
    const parsed = new URL(databaseUrl);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') {
      return false;
    }
    if (!sslMode && LOCAL_DB_HOSTS.has(parsed.hostname.toLowerCase())) {
      return false;
    }
    return { rejectUnauthorized: false };
  } catch {
    return false;
  }
}

export function createDbPool(env: Pick<ApiEnv, 'DATABASE_URL'>): Pool {
  const ssl = resolveDbSslConfig(env.DATABASE_URL);
  return new PgPool({
    connectionString: env.DATABASE_URL,
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    ...(ssl ? { ssl } : {}),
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
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      const code = typeof err === 'object' && err && 'code' in err ? String(err.code) : undefined;
      const message = err instanceof Error ? err.message : 'unknown';
      console.error('[db] health check failed', { code, message });
    }
    const latencyMs = Math.max(0, Math.round((performance.now() - start) * 100) / 100);
    return {
      connected: false,
      latencyMs,
      error: 'Database connectivity check failed',
    };
  }
}
