import { Router } from 'express';
import { z } from 'zod';
import {
  CreateTransactionBodySchema,
  ReverseTransactionBodySchema,
  TransactionListQuerySchema,
} from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createLedgerService } from '../modules/khata/ledgerService.js';

const TransactionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid transaction id'),
});

export interface TransactionsRouterDeps {
  ledgerService: ReturnType<typeof createLedgerService>;
}

export function createTransactionsRouter({ ledgerService }: TransactionsRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');

  router.post('/', memberRoles, async (req, res) => {
    const body = CreateTransactionBodySchema.parse(req.body);
    const ctx = {
      businessId: req.business!.id,
      actorId: req.user!.id,
      role: req.role!,
    };

    let result;
    switch (body.transaction_type) {
      case 'CREDIT':
        result = await ledgerService.addCredit(ctx, {
          customerId: body.customer_id!,
          amount: body.amount,
          description: body.description,
          idempotencyKey: body.idempotency_key,
        });
        break;
      case 'PAYMENT':
        result = await ledgerService.recordPayment(ctx, {
          customerId: body.customer_id!,
          amount: body.amount,
          description: body.description,
          idempotencyKey: body.idempotency_key,
        });
        break;
      case 'SALE':
        result = await ledgerService.recordSale(ctx, {
          customerId: body.customer_id,
          amount: body.amount,
          description: body.description,
          idempotencyKey: body.idempotency_key,
        });
        break;
      case 'ADJUSTMENT':
        result = await ledgerService.adjust(ctx, {
          customerId: body.customer_id!,
          amount: body.amount,
          reason: body.description!,
          idempotencyKey: body.idempotency_key,
        });
        break;
    }

    res.status(result.deduplicated ? 200 : 201).json(result);
  });

  router.get('/', memberRoles, async (req, res) => {
    const query = TransactionListQuerySchema.parse(req.query);
    const result = await ledgerService.listTransactionsPaginated(req.business!.id, {
      customerId: query.customer_id,
      type: query.type,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    });

    res.status(200).json(result);
  });

  router.post('/:id/reverse', requireRole('owner', 'manager'), async (req, res) => {
    const { id } = TransactionIdParamsSchema.parse(req.params);
    const body = ReverseTransactionBodySchema.parse(req.body);
    const result = await ledgerService.reverse(
      {
        businessId: req.business!.id,
        actorId: req.user!.id,
        role: req.role!,
      },
      {
        transactionId: id,
        idempotencyKey: body.idempotency_key,
        reason: body.reason,
      },
    );

    res.status(result.deduplicated ? 200 : 201).json(result);
  });

  return router;
}
