import { Router } from 'express';
import { HealthResponseSchema, type DbStatus } from '@hisabai/shared';

export interface HealthRouterDeps {
  appVersion: string;
  checkDb: () => Promise<DbStatus>;
}

export function createHealthRouter({ appVersion, checkDb }: HealthRouterDeps): Router {
  const router = Router();

  router.get('/health', async (req, res) => {
    void req;
    const db = await checkDb();
    const payload = HealthResponseSchema.parse({
      status: db.connected ? 'ok' : 'error',
      service: 'hisabai-api',
      version: appVersion,
      timestamp: new Date().toISOString(),
      db,
    });

    res.status(db.connected ? 200 : 503).json(payload);
  });

  return router;
}
