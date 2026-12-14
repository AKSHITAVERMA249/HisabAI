import { z } from 'zod';

export const SubscriptionStatusSchema = z.enum([
  'trialing',
  'active',
  'past_due',
  'expired',
  'cancelled',
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const PlanLimitsSchema = z.object({
  messages_per_month: z.number().int().positive(),
  customers: z.number().int().positive(),
  staff: z.number().int().positive(),
  ai_requests: z.number().int().positive(),
});
export type PlanLimits = z.infer<typeof PlanLimitsSchema>;

export const PlanSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  price_inr: z.string(),
  billing_cycle_days: z.number().int().positive(),
  limits: PlanLimitsSchema,
  is_active: z.boolean(),
});
export type Plan = z.infer<typeof PlanSchema>;

export const CheckoutSubscriptionBodySchema = z
  .object({
    plan_id: z.string().trim().min(1).max(60),
    activate_immediately: z.boolean().default(true),
  })
  .strict();
export type CheckoutSubscriptionBody = z.infer<typeof CheckoutSubscriptionBodySchema>;

export interface SubscriptionRecord {
  id: string;
  business_id: string;
  plan_id: string;
  plan_name: string;
  status: SubscriptionStatus;
  started_at: string;
  expires_at: string;
  trial_ends_at: string | null;
  provider: string;
  provider_subscription_id: string | null;
  limits: PlanLimits;
  is_expired: boolean;
}

export interface UsageCounterRecord {
  business_id: string;
  period_month: string;
  whatsapp_messages_count: number;
  ai_requests_count: number;
  warned_wa_80: boolean;
  warned_ai_80: boolean;
}

export interface OperationalAlertSummary {
  window_hours: number;
  failed_webhooks: number;
  failed_ai_requests: number;
  failed_whatsapp_messages: number;
  failed_reminders: number;
  alerts: Array<{
    severity: 'warning' | 'critical';
    category: 'webhook' | 'ai' | 'whatsapp' | 'reminder';
    count: number;
    message: string;
  }>;
}
