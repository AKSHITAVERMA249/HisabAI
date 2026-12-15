import { z } from 'zod';

const ConfidenceSchema = z.number().min(0).max(1);
const MissingFieldsSchema = z.array(z.string()).optional();
const ClarificationQuestionSchema = z.string().nullable().optional();
const NullableStringSchema = z.string().trim().min(1).nullable().optional();
const OptionalAmountSchema = z
  .union([z.number().finite().positive(), z.string().trim().min(1)])
  .nullable()
  .optional();
const OptionalNonNegativeSchema = z
  .union([z.number().finite().min(0), z.string().trim().min(1)])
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

export const PhotoKhataEntrySchema = z.object({
  customer_name: NullableStringSchema,
  amount: OptionalAmountSchema,
  transaction_type: z.enum(['CREDIT', 'PAYMENT', 'SALE']).default('CREDIT'),
  description: NullableStringSchema,
});

export const AddTransactionIntentSchema = z.object({
  intent: z.literal('add_transaction'),
  customer_name: NullableStringSchema,
  amount: OptionalAmountSchema,
  transaction_type: z.enum(['CREDIT', 'SALE', 'ADJUSTMENT']).default('CREDIT'),
  currency: z.literal('INR').default('INR'),
  description: NullableStringSchema,
  entries: z.array(PhotoKhataEntrySchema).optional(),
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
  entries: z.array(PhotoKhataEntrySchema).optional(),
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

export const MilkRecordDraftItemSchema = z.object({
  customer_name: NullableStringSchema,
  quantity_litres: OptionalAmountSchema,
  session: z.enum(['morning', 'evening']).nullable().optional(),
  fat: OptionalNonNegativeSchema,
  snf: OptionalNonNegativeSchema,
  record_date: NullableStringSchema,
});

export const AddMilkRecordIntentSchema = z.object({
  intent: z.literal('add_milk_record'),
  customer_name: NullableStringSchema,
  quantity_litres: OptionalAmountSchema,
  session: z.enum(['morning', 'evening']).nullable().optional(),
  fat: OptionalNonNegativeSchema,
  snf: OptionalNonNegativeSchema,
  record_date: NullableStringSchema,
  entries: z.array(MilkRecordDraftItemSchema).optional(),
  confidence: ConfidenceSchema,
  requires_confirmation: z.boolean().default(true),
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const GetMilkSummaryIntentSchema = z.object({
  intent: z.literal('get_milk_summary'),
  customer_name: NullableStringSchema,
  date: NullableStringSchema,
  date_from: NullableStringSchema,
  date_to: NullableStringSchema,
  session: z.enum(['morning', 'evening']).nullable().optional(),
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const OpenDashboardIntentSchema = z.object({
  intent: z.literal('open_dashboard'),
  confidence: ConfidenceSchema,
  missing_fields: MissingFieldsSchema,
  clarification_question: ClarificationQuestionSchema,
});

export const AnalysisPeriodSchema = z.enum(['7d', '30d', '90d']);
export type AnalysisPeriod = z.infer<typeof AnalysisPeriodSchema>;

export const AnalysisFocusSchema = z.enum(['overall', 'products', 'growth']);
export type AnalysisFocus = z.infer<typeof AnalysisFocusSchema>;

export const GetSalesInsightsIntentSchema = z.object({
  intent: z.literal('get_sales_insights'),
  period: AnalysisPeriodSchema.nullable().optional(),
  focus: AnalysisFocusSchema.nullable().optional(),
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
  AddMilkRecordIntentSchema,
  GetMilkSummaryIntentSchema,
  OpenDashboardIntentSchema,
  GetSalesInsightsIntentSchema,
  UnknownIntentSchema,
]);

export type IntentName = IntentResult['intent'];
export type IntentResult = z.infer<typeof IntentResultSchema>;

export const PhotoKhataResultSchema = z.object({
  entries: z.array(PhotoKhataEntrySchema).max(20).default([]),
  confidence: ConfidenceSchema,
  clarification_question: ClarificationQuestionSchema,
});

export type PhotoKhataEntry = z.infer<typeof PhotoKhataEntrySchema>;
export type PhotoKhataResult = z.infer<typeof PhotoKhataResultSchema>;

export const AiSalesAnalysisQuerySchema = z.object({
  period: AnalysisPeriodSchema.default('7d'),
});

export const TopProductInsightSchema = z.object({
  product_name: z.string().trim().min(1).max(80),
  mention_count: z.number().int().min(1),
  demand_level: z.enum(['high', 'medium', 'emerging']),
  approx_sales_note: z.string().trim().min(1).max(120),
});

export const SalesAnalysisAIResultSchema = z.object({
  summary_headline: z.string().trim().min(1).max(240),
  top_products: z.array(TopProductInsightSchema).max(8).default([]),
  demand_trend_note: z.string().trim().min(1).max(300),
  sales_improvement_tips: z.array(z.string().trim().min(1).max(240)).min(1).max(5),
  khata_health_note: z.string().trim().min(1).max(240),
  data_quality_note: NullableStringSchema,
});

export const SalesAnalysisMetricsSchema = z.object({
  period: AnalysisPeriodSchema,
  period_start: z.string(),
  period_end: z.string(),
  timezone: z.literal('Asia/Kolkata'),
  total_sales: z.string(),
  credit_added: z.string(),
  payments_collected: z.string(),
  gross_business_volume: z.string(),
  total_outstanding: z.string(),
  overdue_customer_count: z.number().int().nonnegative(),
  transaction_count: z.number().int().nonnegative(),
  described_transaction_count: z.number().int().nonnegative(),
  previous_period_volume: z.string(),
  volume_change_percent: z.number().nullable(),
  busiest_day_label: z.string().nullable(),
  busiest_day_volume: z.string().nullable(),
  total_milk_litres: z.string().nullable().optional(),
  total_milk_amount: z.string().nullable().optional(),
});

export const BusinessSalesAnalysisResponseSchema = z.object({
  business_id: z.string().uuid(),
  business_type: z.enum(['shopkeeper', 'dairy']),
  metrics: SalesAnalysisMetricsSchema,
  insights: SalesAnalysisAIResultSchema,
  ai_status: z.enum(['ai', 'fallback']),
});

export type TopProductInsight = z.infer<typeof TopProductInsightSchema>;
export type SalesAnalysisAIResult = z.infer<typeof SalesAnalysisAIResultSchema>;
export type SalesAnalysisMetrics = z.infer<typeof SalesAnalysisMetricsSchema>;
export type BusinessSalesAnalysisResponse = z.infer<typeof BusinessSalesAnalysisResponseSchema>;
