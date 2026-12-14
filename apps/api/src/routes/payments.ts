import { Router } from 'express';
import { z } from 'zod';
import {
  CreatePaymentRequestBodySchema,
  UpsertMerchantPaymentAccountBodySchema,
} from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createPaymentService } from '../modules/payments/paymentService.js';

export interface PaymentsRouterDeps {
  paymentService: ReturnType<typeof createPaymentService>;
}

const CustomerQuerySchema = z.object({
  customer_id: z.string().uuid('Invalid customer_id').optional(),
});

export function createPaymentsRouter({ paymentService }: PaymentsRouterDeps): Router {
  const router = Router();
  const ownerOnly = requireRole('owner');
  const managerRoles = requireRole('owner', 'manager');
  const memberRoles = requireRole('owner', 'manager', 'staff');

  router.get('/merchant-account', managerRoles, async (req, res) => {
    const merchantAccount = await paymentService.getMerchantAccount(req.business!.id);
    res.json({ merchantAccount });
  });

  router.post('/merchant-account', ownerOnly, async (req, res) => {
    const body = UpsertMerchantPaymentAccountBodySchema.parse(req.body);
    const merchantAccount = await paymentService.upsertMerchantAccount({
      businessId: req.business!.id,
      actorId: req.user!.id,
      provider: body.provider,
      providerAccountId: body.provider_account_id,
      kycStatus: body.kyc_status,
      isActive: body.is_active,
    });
    res.status(201).json({ merchantAccount });
  });

  router.get('/requests', memberRoles, async (req, res) => {
    const query = CustomerQuerySchema.parse(req.query);
    const paymentRequests = await paymentService.listPaymentRequests(
      req.business!.id,
      query.customer_id,
    );
    res.json({ paymentRequests });
  });

  router.post('/requests', memberRoles, async (req, res) => {
    const body = CreatePaymentRequestBodySchema.parse(req.body);
    const paymentRequest = await paymentService.createPaymentRequest({
      businessId: req.business!.id,
      customerId: body.customer_id,
      actorId: req.user!.id,
      amount: body.amount,
      idempotencyKey: body.idempotency_key,
    });
    res.status(201).json({ paymentRequest });
  });

  return router;
}
