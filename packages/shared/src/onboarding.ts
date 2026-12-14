import { z } from 'zod';
import { BusinessTypeSchema } from './tenant.js';

export const PhoneE164Schema = z
  .string()
  .trim()
  .regex(/^\+[1-9][0-9]{6,14}$/, 'Phone number must be in E.164 format (e.g. +919876543210)');

export const OnboardingStateSchema = z.enum([
  'NEW',
  'ASK_SHOP_NAME',
  'ASK_BUSINESS_TYPE',
  'ASK_FIRST_ENTRY',
  'COMPLETED',
]);

export const ShopNameSchema = z
  .string()
  .trim()
  .min(1, 'Dukaan ka naam khali nahi ho sakta')
  .max(80, 'Dukaan ka naam 80 aksharon se kam rakhein');

export const OnboardingInputSchema = z.object({
  phone_e164: PhoneE164Schema,
  kind: z.enum(['text', 'button']),
  value: z.string(),
});

export const OnboardingReplyButtonSchema = z.object({
  id: BusinessTypeSchema,
  title: z.string().min(1),
});

export const OnboardingReplySchema = z.object({
  type: z.enum(['text', 'buttons']),
  body: z.string().min(1),
  buttons: z.array(OnboardingReplyButtonSchema).optional(),
});

export const OnboardingCollectedSchema = z.object({
  shop_name: z.string().optional(),
  business_type: BusinessTypeSchema.optional(),
  first_entry_text: z.string().nullable().optional(),
  business_id: z.string().uuid().optional(),
  is_additional_business: z.boolean().optional(),
});

export type OnboardingState = z.infer<typeof OnboardingStateSchema>;
export type OnboardingInput = z.infer<typeof OnboardingInputSchema>;
export type OnboardingReplyButton = z.infer<typeof OnboardingReplyButtonSchema>;
export type OnboardingReply = z.infer<typeof OnboardingReplySchema>;
export type OnboardingCollected = z.infer<typeof OnboardingCollectedSchema>;
