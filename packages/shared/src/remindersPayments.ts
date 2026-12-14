import { z } from 'zod';
import { PositiveMoneyAmountSchema } from './khata.js';

export const ReminderStatusSchema = z.enum(['pending', 'approved', 'sent', 'cancelled', 'failed']);

export const ReminderTypeSchema = z.enum(['manual', 'auto_due', 'auto_plus_2d', 'auto_plus_7d']);

export const PaymentRequestStatusSchema = z.enum([
  'CREATED',
  'PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'FAILED',
  'EXPIRED',
  'REFUNDED',
]);

export const SettlementStatusSchema = z.enum([
  'NOT_APPLICABLE',
  'PENDING',
  'PROCESSING',
  'SETTLED',
  'FAILED',
]);

export const BusinessReminderSettingsSchema = z.object({
  business_id: z.string().uuid(),
  auto_reminders_enabled: z.boolean(),
  intervals_days: z.array(z.number().int().min(0).max(365)),
  dedup_window_hours: z.number().int().min(1).max(720),
  updated_at: z.string(),
});

export const UpdateReminderSettingsBodySchema = z
  .object({
    auto_reminders_enabled: z.boolean().optional(),
    intervals_days: z.array(z.number().int().min(0).max(365)).min(1).max(10).optional(),
    dedup_window_hours: z.number().int().min(1).max(720).optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.auto_reminders_enabled !== undefined ||
      d.intervals_days !== undefined ||
      d.dedup_window_hours !== undefined,
    'At least one setting must be provided',
  );

export const CreateReminderBodySchema = z
  .object({
    customer_id: z.string().uuid(),
    reminder_type: ReminderTypeSchema.default('manual'),
    scheduled_at: z.string().datetime().optional(),
    include_payment_link: z.boolean().default(true),
  })
  .strict();

export const UpsertMerchantPaymentAccountBodySchema = z
  .object({
    provider: z.string().trim().min(1).max(40).default('mock'),
    provider_account_id: z.string().trim().min(2).max(120),
    kyc_status: z.enum(['pending', 'verified', 'rejected']).default('verified'),
    is_active: z.boolean().default(true),
  })
  .strict();

export const CreatePaymentRequestBodySchema = z
  .object({
    customer_id: z.string().uuid(),
    amount: PositiveMoneyAmountSchema.optional(),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export const MockPaymentWebhookPayloadSchema = z.object({
  provider_event_id: z.string().trim().min(1),
  event_type: z.enum([
    'payment.captured',
    'payment.failed',
    'settlement.processed',
    'refund.processed',
  ]),
  provider_link_id: z.string().trim().min(1),
  provider_payment_id: z.string().trim().min(1),
  provider_account_id: z.string().trim().min(1),
  amount: z.union([z.string(), z.number()]).optional(),
  currency: z.string().trim().default('INR'),
  settlement_id: z.string().trim().optional(),
});

export type ReminderStatus = z.infer<typeof ReminderStatusSchema>;
export type ReminderType = z.infer<typeof ReminderTypeSchema>;
export type PaymentRequestStatus = z.infer<typeof PaymentRequestStatusSchema>;
export type SettlementStatus = z.infer<typeof SettlementStatusSchema>;
export type BusinessReminderSettings = z.infer<typeof BusinessReminderSettingsSchema>;
export type UpdateReminderSettingsBody = z.infer<typeof UpdateReminderSettingsBodySchema>;
export type CreateReminderBody = z.infer<typeof CreateReminderBodySchema>;
export type UpsertMerchantPaymentAccountBody = z.infer<
  typeof UpsertMerchantPaymentAccountBodySchema
>;
export type CreatePaymentRequestBody = z.infer<typeof CreatePaymentRequestBodySchema>;
export type MockPaymentWebhookPayload = z.infer<typeof MockPaymentWebhookPayloadSchema>;
