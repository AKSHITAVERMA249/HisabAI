import crypto from 'node:crypto';
import { Router } from 'express';
import { WhatsAppHubVerifyQuerySchema, WhatsAppWebhookPayloadSchema } from '@hisabai/shared';
import type { ApiEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';
import type { createPaymentService } from '../modules/payments/paymentService.js';
import type { createInboundWhatsAppProcessor } from '../modules/whatsapp/inboundProcessor.js';
import { verifyMetaSignature } from '../modules/whatsapp/signature.js';

export interface WebhooksRouterDeps {
  env: Pick<ApiEnv, 'WHATSAPP_VERIFY_TOKEN' | 'WHATSAPP_APP_SECRET'>;
  inboundProcessor: ReturnType<typeof createInboundWhatsAppProcessor>;
  paymentService?: ReturnType<typeof createPaymentService>;
}

function timingSafeEqualsString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createWebhooksRouter({
  env,
  inboundProcessor,
  paymentService,
}: WebhooksRouterDeps): Router {
  const router = Router();

  router.get('/api/webhooks/whatsapp', (req, res, next) => {
    const parsed = WhatsAppHubVerifyQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      next(new AppError(403, 'FORBIDDEN', 'Invalid webhook verification parameters'));
      return;
    }

    const mode = parsed.data['hub.mode'];
    const token = parsed.data['hub.verify_token'];
    const challenge = parsed.data['hub.challenge'];

    if (mode !== 'subscribe' || !timingSafeEqualsString(token, env.WHATSAPP_VERIFY_TOKEN)) {
      next(new AppError(403, 'FORBIDDEN', 'Webhook verification failed'));
      return;
    }

    res.status(200).type('text/plain').send(challenge);
  });

  router.post('/api/webhooks/whatsapp', (req, res, next) => {
    const signatureHeader = req.header('x-hub-signature-256');
    if (!verifyMetaSignature(req.rawBody, signatureHeader, env.WHATSAPP_APP_SECRET)) {
      next(new AppError(401, 'UNAUTHORIZED', 'Invalid webhook signature'));
      return;
    }

    const payload = WhatsAppWebhookPayloadSchema.parse(req.body);
    inboundProcessor.enqueueWebhookPayload(payload);

    // Respond 200 fast; processing runs async in-process
    res.status(200).json({ status: 'ok' });
  });

  if (paymentService) {
    router.post('/api/webhooks/payments/:provider', async (req, res, next) => {
      try {
        const providerName = req.params.provider;
        const signatureHeader =
          req.header('x-payment-signature') ?? req.header('x-razorpay-signature');
        const result = await paymentService.handleWebhook({
          providerName,
          rawBody: req.rawBody,
          signatureHeader,
          body: req.body,
        });
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    });
  }

  return router;
}
