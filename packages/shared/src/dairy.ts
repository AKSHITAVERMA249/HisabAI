import { z } from 'zod';
import { formatPaiseToDecimal, IsoDateOnlySchema, parseDecimalToPaise } from './khata.js';

export const MilkSessionSchema = z.enum(['morning', 'evening']);
export type MilkSession = z.infer<typeof MilkSessionSchema>;

export const SettlementRecordStatusSchema = z.enum(['generated', 'reversed']);
export type SettlementRecordStatus = z.infer<typeof SettlementRecordStatusSchema>;

export const MonthKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be in YYYY-MM format');

function makeBoundedDecimalSchema(params: {
  minExclusiveZero: boolean;
  maxScaled: bigint;
  label: string;
}) {
  return z.union([z.string(), z.number()]).transform((val, ctx) => {
    const scaled = parseDecimalToPaise(val, { allowNegative: false });
    if (
      scaled === null ||
      (params.minExclusiveZero ? scaled <= 0n : scaled < 0n) ||
      scaled > params.maxScaled
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${params.label} must be ${params.minExclusiveZero ? 'greater than 0' : 'non-negative'} with at most 2 decimal places`,
      });
      return z.NEVER;
    }
    return formatPaiseToDecimal(scaled);
  });
}

// NUMERIC(8,2) supports up to 999999.99
export const MilkQuantitySchema = makeBoundedDecimalSchema({
  minExclusiveZero: true,
  maxScaled: 99_999_999n,
  label: 'Quantity (litres)',
});

export const MilkRateValueSchema = makeBoundedDecimalSchema({
  minExclusiveZero: true,
  maxScaled: 99_999_999n,
  label: 'Rate',
});

// NUMERIC(4,2) supports up to 99.99
export const FatSnfPercentSchema = makeBoundedDecimalSchema({
  minExclusiveZero: false,
  maxScaled: 9_999n,
  label: 'Fat/SNF percentage',
});

export const NonNegativeMoneyAmountSchema = makeBoundedDecimalSchema({
  minExclusiveZero: false,
  maxScaled: 999_999_999_999_99n,
  label: 'Amount',
});

export const UpdateDairySettingsBodySchema = z
  .object({
    allow_multiple_entries_per_session: z.boolean(),
  })
  .strict();

export type UpdateDairySettingsBody = z.infer<typeof UpdateDairySettingsBodySchema>;

export const CreateMilkRateBodySchema = z
  .object({
    rate: MilkRateValueSchema,
    effective_from: IsoDateOnlySchema,
  })
  .strict();

export type CreateMilkRateBody = z.infer<typeof CreateMilkRateBodySchema>;

export const CreateFatSnfRateBodySchema = z
  .object({
    min_fat: FatSnfPercentSchema,
    max_fat: FatSnfPercentSchema,
    min_snf: FatSnfPercentSchema.default('0.00'),
    max_snf: FatSnfPercentSchema.default('99.99'),
    rate: MilkRateValueSchema,
    effective_from: IsoDateOnlySchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const minFat = parseDecimalToPaise(data.min_fat) ?? 0n;
    const maxFat = parseDecimalToPaise(data.max_fat) ?? 0n;
    const minSnf = parseDecimalToPaise(data.min_snf) ?? 0n;
    const maxSnf = parseDecimalToPaise(data.max_snf) ?? 0n;
    if (maxFat < minFat) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['max_fat'],
        message: 'max_fat must be greater than or equal to min_fat',
      });
    }
    if (maxSnf < minSnf) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['max_snf'],
        message: 'max_snf must be greater than or equal to min_snf',
      });
    }
  });

export type CreateFatSnfRateBody = z.infer<typeof CreateFatSnfRateBodySchema>;

export const RecordMilkEntryBodySchema = z
  .object({
    customer_id: z.string().uuid('Invalid customer_id'),
    record_date: IsoDateOnlySchema.optional(),
    session: MilkSessionSchema,
    quantity_litres: MilkQuantitySchema,
    fat: FatSnfPercentSchema.nullable().optional(),
    snf: FatSnfPercentSchema.nullable().optional(),
    rate: MilkRateValueSchema.optional(),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export type RecordMilkEntryBody = z.infer<typeof RecordMilkEntryBodySchema>;

export const ListMilkRecordsQuerySchema = z.object({
  date: IsoDateOnlySchema.optional(),
  from: IsoDateOnlySchema.optional(),
  to: IsoDateOnlySchema.optional(),
  session: MilkSessionSchema.optional(),
  customer_id: z.string().uuid().optional(),
});

export const GenerateSettlementBodySchema = z
  .object({
    customer_id: z.string().uuid('Invalid customer_id'),
    period_start: IsoDateOnlySchema,
    period_end: IsoDateOnlySchema,
    deductions: NonNegativeMoneyAmountSchema.default('0.00'),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict()
  .refine((d) => d.period_end >= d.period_start, {
    path: ['period_end'],
    message: 'period_end must be on or after period_start',
  });

export type GenerateSettlementBody = z.infer<typeof GenerateSettlementBodySchema>;

export const ReverseSettlementBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export type ReverseSettlementBody = z.infer<typeof ReverseSettlementBodySchema>;

export interface DairySettings {
  business_id: string;
  allow_multiple_entries_per_session: boolean;
  updated_at: string;
}

export interface MilkRate {
  id: string;
  business_id: string;
  rate: string;
  effective_from: string;
  created_by: string | null;
  created_at: string;
}

export interface MilkFatSnfRate {
  id: string;
  business_id: string;
  min_fat: string;
  max_fat: string;
  min_snf: string;
  max_snf: string;
  rate: string;
  effective_from: string;
  created_by: string | null;
  created_at: string;
}

export interface MilkRecord {
  id: string;
  business_id: string;
  customer_id: string;
  customer_name?: string;
  record_date: string;
  session: MilkSession;
  quantity_litres: string;
  fat: string | null;
  snf: string | null;
  rate: string;
  total_amount: string;
  allow_multiple: boolean;
  idempotency_key: string;
  created_by: string | null;
  created_at: string;
}

export interface DairyDailySummary {
  date: string;
  timezone: 'Asia/Kolkata';
  morning_litres: string;
  morning_amount: string;
  evening_litres: string;
  evening_amount: string;
  total_litres: string;
  total_amount: string;
  record_count: number;
  customer_count: number;
}

export interface CustomerMonthlyMilkTotal {
  customer_id: string;
  customer_name: string;
  morning_litres: string;
  evening_litres: string;
  total_litres: string;
  total_amount: string;
  entry_count: number;
}

export interface SettlementRecord {
  id: string;
  business_id: string;
  customer_id: string;
  customer_name?: string;
  period_start: string;
  period_end: string;
  total_milk_amount: string;
  advances: string;
  deductions: string;
  net_payable: string;
  status: SettlementRecordStatus;
  idempotency_key: string;
  milk_ledger_transaction_id: string;
  deduction_ledger_transaction_id: string | null;
  reversal_transaction_id: string | null;
  deduction_reversal_transaction_id: string | null;
  reversed_at: string | null;
  reversed_by: string | null;
  reversal_reason: string | null;
  created_by: string | null;
  created_at: string;
}
