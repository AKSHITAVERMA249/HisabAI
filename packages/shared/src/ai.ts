import { z } from 'zod';

const ConfidenceSchema = z.number().min(0).max(1);
const MissingFieldsSchema = z.array(z.string()).optional();
const ClarificationQuestionSchema = z.string().nullable().optional();
const NullableStringSchema = z.string().trim().min(1).nullable().optional();
const OptionalAmountSchema = z
  .union([z.number().finite().positive(), z.string().trim().min(1)])
  .nullable()
  .optional();

export const AddCustomerIntentSchema = z.object({
  intent: z.literal('add_customer'),
  customer_name: NullableStringSchema,
  phone: NullableStringSchema,
  confidence: ConfidenceSchema,
  requires_confirmation: z.boolean().default(true),
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const UpdateCustomerIntentSchema = z.object({
  intent: z.literal('update_customer'),
  customer_name: NullableStringSchema,
  new_name: NullableStringSchema,
  phone: NullableStringSchema,
  confidence: ConfidenceSchema,
  requires_confirmation: z.boolean().default(true),
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const AddTransactionIntentSchema = z.object({
  intent: z.literal('add_transaction'),
  customer_name: NullableStringSchema,
  amount: OptionalAmountSchema,
  transaction_type: z.enum(['CREDIT', 'SALE', 'ADJUSTMENT']).default('CREDIT'),
  currency: z.literal('INR').default('INR'),
  description: NullableStringSchema,
  confidence: ConfidenceSchema,
  requires_confirmation: z.boolean().default(true),
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const RecordPaymentIntentSchema = z.object({
  intent: z.literal('record_payment'),
  customer_name: NullableStringSchema,
  amount: OptionalAmountSchema,
  currency: z.literal('INR').default('INR'),
  description: NullableStringSchema,
  confidence: ConfidenceSchema,
  requires_confirmation: z.boolean().default(true),
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const CheckBalanceIntentSchema = z.object({
  intent: z.literal('check_balance'),
  customer_name: NullableStringSchema,
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const GetHistoryIntentSchema = z.object({
  intent: z.literal('get_history'),
  customer_name: NullableStringSchema,
  date_from: NullableStringSchema,
  date_to: NullableStringSchema,
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const GetDailySummaryIntentSchema = z.object({
  intent: z.literal('get_daily_summary'),
  date: NullableStringSchema,
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const SendReminderIntentSchema = z.object({
  intent: z.literal('send_reminder'),
  customer_name: NullableStringSchema,
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const SwitchBusinessIntentSchema = z.object({
  intent: z.literal('switch_business'),
  business_name: NullableStringSchema,
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const UnknownIntentSchema = z.object({
  intent: z.literal('unknown'),
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const IntentResultSchema = z.discriminatedUnion('intent', [
  AddCustomerIntentSchema,
  UpdateCustomerIntentSchema,
  AddTransactionIntentSchema,
  RecordPaymentIntentSchema,
  CheckBalanceIntentSchema,
  GetHistoryIntentSchema,
  GetDailySummaryIntentSchema,
  SendReminderIntentSchema,
  SwitchBusinessIntentSchema,
  UnknownIntentSchema,
]);

export type IntentName = IntentResult['intent'];
export type IntentResult = z.infer<typeof IntentResultSchema>;
