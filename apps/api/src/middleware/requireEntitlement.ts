import type { RequestHandler } from 'express';
import { AppError } from './errorHandler.js';
import type {
  createSubscriptionService,
  EntitlementAction,
} from '../modules/subscriptions/subscriptionService.js';

export function createRequireEntitlement(
  subscriptionService: ReturnType<typeof createSubscriptionService>,
  actionKind: EntitlementAction['kind'],
): RequestHandler {
  return async (req, res, next) => {
    try {
      if (!req.business) {
        next(new AppError(403, 'FORBIDDEN', 'Access denied to business'));
        return;
      }

      if (req.business.status === 'suspended') {
        next(
          new AppError(
            403,
            'FORBIDDEN',
            'This business is temporarily suspended. Please contact support.',
          ),
        );
        return;
      }

      const decision = await subscriptionService.checkEntitlement(req.business.id, {
        kind: actionKind,
      });

      if (decision.expired) {
        res.setHeader('X-HisabAI-Subscription-Status', 'expired');
      }

      if (!decision.allowed) {
        next(
          new AppError(
            403,
            'FORBIDDEN',
            decision.message ?? 'Subscription plan restriction prevents this action',
            {
              reason: decision.reason ?? 'ENTITLEMENT_DENIED',
              plan_id: decision.subscription.plan_id,
              subscription_status: decision.subscription.status,
            },
          ),
        );
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
