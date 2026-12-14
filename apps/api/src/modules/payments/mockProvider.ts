import crypto from 'node:crypto';
import {
  formatPaiseToDecimal,
  MockPaymentWebhookPayloadSchema,
  parseDecimalToPaise,
} from '@hisabai/shared';
import { AppError } from '../../middleware/errorHandler.js';
import type {
  CreatedPaymentLink,
  CreatePaymentLinkInput,
  ParsedPaymentWebhookEvent,
  PaymentProvider,
} from './types.js';

export interface MockPaymentProviderDeps {
  apiPublicUrl: string;
  webhookSecret: string;
  now?: () => Date;
}

export function computeMockPaymentSignature(rawBody: Buffer, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function createMockPaymentProvider(deps: MockPaymentProviderDeps): PaymentProvider {
  const nowFn = deps.now ?? (() => new Date());

  return {
    name: 'mock',

    async createPaymentLink(input: CreatePaymentLinkInput): Promise<CreatedPaymentLink> {
      const suffix = crypto.randomBytes(8).toString('hex');
      const providerLinkId = `plink_mock_${suffix}`;
      const paymentUrl = `${deps.apiPublicUrl}/pay/mock/${providerLinkId}?amount=${encodeURIComponent(input.amount)}`;
      const expiresAt = new Date(nowFn().getTime() + 7 * 24 * 60 * 60 * 1000);
      return {
        providerLinkId,
        paymentUrl,
        expiresAt,
      };
    },

    verifyWebhookSignature(
      rawBody: Buffer | undefined,
      signatureHeader: string | undefined,
    ): boolean {
      if (!rawBody || !signatureHeader) {
        return false;
      }

      const expected = computeMockPaymentSignature(rawBody, deps.webhookSecret);
      const expectedHex = expected.slice('sha256='.length);
      const candidate = signatureHeader.startsWith('sha256=')
        ? signatureHeader.slice('sha256='.length)
        : signatureHeader;

      const a = Buffer.from(candidate, 'utf8');
      const b = Buffer.from(expectedHex, 'utf8');
      if (a.length !== b.length) {
        return false;
      }
      return crypto.timingSafeEqual(a, b);
    },

    parseWebhookEvent(payload: unknown): ParsedPaymentWebhookEvent {
      const parsed = MockPaymentWebhookPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Invalid mock payment webhook payload',
          parsed.error.issues,
        );
      }

      let formattedAmount: string | undefined;
      if (parsed.data.amount !== undefined) {
        const paise = parseDecimalToPaise(parsed.data.amount, { allowNegative: true });
        if (paise === null) {
          formattedAmount = '-1.00';
        } else {
          formattedAmount = formatPaiseToDecimal(paise);
        }
      }

      return {
        providerEventId: parsed.data.provider_event_id,
        eventType: parsed.data.event_type,
        providerLinkId: parsed.data.provider_link_id,
        providerPaymentId: parsed.data.provider_payment_id,
        providerAccountId: parsed.data.provider_account_id,
        amount: formattedAmount,
        currency: parsed.data.currency,
        settlementId: parsed.data.settlement_id,
      };
    },
  };
}
