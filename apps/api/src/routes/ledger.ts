import { Router } from 'express';
import { z } from 'zod';
import { DailyReportQuerySchema, StatementQuerySchema } from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createLedgerService } from '../modules/khata/ledgerService.js';

const LedgerCustomerParamsSchema = z.object({
  customerId: z.string().uuid('Invalid customerId'),
});

export interface LedgerRouterDeps {
  ledgerService: ReturnType<typeof createLedgerService>;
}

export function createLedgerRouter({ ledgerService }: LedgerRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  // Registered before /:customerId so "summary" is never treated as a customerId.
  router.get('/summary', memberRoles, async (req, res) => {
    const summary = await ledgerService.getBusinessSummary(req.business!.id);
    res.status(200).json(summary);
  });

  router.get('/:customerId', memberRoles, async (req, res) => {
    const { customerId } = LedgerCustomerParamsSchema.parse(req.params);
    const range = StatementQuerySchema.parse(req.query);
    const statement = await ledgerService.getStatement(req.business!.id, customerId, range);

    res.status(200).json(statement);
  });

  return router;
}

export function createReportsRouter({ ledgerService }: LedgerRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  router.get('/daily', memberRoles, async (req, res) => {
    const query = DailyReportQuerySchema.parse(req.query);
    const summary = await ledgerService.getDailySummary(req.business!.id, query.date);

    res.status(200).json(summary);
  });

  return router;
}
