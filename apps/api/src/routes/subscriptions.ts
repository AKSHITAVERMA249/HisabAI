import { Router, type RequestHandler } from 'express';
import { CheckoutSubscriptionBodySchema } from '@hisabai/shared';
import { requireRole } from '../middleware/requireRole.js';
import type { createSubscriptionService } from '../modules/subscriptions/subscriptionService.js';
import type { WhatsAppClient } from '../modules/whatsapp/whatsappClient.js';

export interface SubscriptionsRouterDeps {
  subscriptionService: ReturnType<typeof createSubscriptionService>;
  resolveBusiness: RequestHandler;
}

export function createSubscriptionsRouter({
  subscriptionService,
  resolveBusiness,
}: SubscriptionsRouterDeps): Router {
  const router = Router();
  const memberRoles = requireRole('owner', 'manager', 'staff');
  const managerRoles = requireRole('owner', 'manager');

  router.get('/plans', async (_req, res) => {
    const plans = await subscriptionService.listPlans();
    res.status(200).json({ plans });
  });

  router.get('/current', resolveBusiness, memberRoles, async (req, res) => {
    const current = await subscriptionService.getSubscriptionAndUsage(req.business!.id);
    res.status(200).json(current);
  });

  router.post('/checkout', resolveBusiness, managerRoles, async (req, res) => {
    const body = CheckoutSubscriptionBodySchema.parse(req.body);
    const result = await subscriptionService.checkoutAndUpgrade({
      businessId: req.business!.id,
      actorId: req.user!.id,
      role: req.role!,
      planId: body.plan_id,
      activateImmediately: body.activate_immediately,
    });
    res.status(200).json(result);
  });

  return router;
}

export function createInternalSubscriptionsRouter(deps: {
  subscriptionService: ReturnType<typeof createSubscriptionService>;
  whatsappClient: WhatsAppClient;
}): Router {
  const router = Router();

  router.post('/expiry-run', async (_req, res) => {
    const summary = await deps.subscriptionService.runExpiryNotifications({
      sendWhatsAppText: (phoneE164, body) => deps.whatsappClient.sendText(phoneE164, body),
    });
    res.status(200).json({ ok: true, ...summary });
  });

  return router;
}
