import { z } from 'zod';

const POSITIVE_DECIMAL_RE = /^(\d{1,12})(?:\.(\d{1,2}))?$/;
const SIGNED_DECIMAL_RE = /^(-)?(\d{1,12})(?:\.(\d{1,2}))?$/;
const YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseDecimalToPaise(
  raw: string | number,
  options: { allowNegative?: boolean } = {},
): bigint | null {
  let str: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return null;
    }
    str = String(raw);
    if (/[eE]/.test(str)) {
      return null;
    }
  } else if (typeof raw === 'string') {
    str = raw.trim();
  } else {
    return null;
  }

  const regex = options.allowNegative ? SIGNED_DECIMAL_RE : POSITIVE_DECIMAL_RE;
  const match = regex.exec(str);
  if (!match) {
    return null;
  }

  const isNegative = options.allowNegative ? match[1] === '-' : false;
  const wholePart = options.allowNegative ? match[2]! : match[1]!;
  const fracPart = (options.allowNegative ? match[3] : match[2]) ?? '';
  const paise = BigInt(wholePart) * 100n + BigInt(fracPart.padEnd(2, '0'));

  return isNegative ? -paise : paise;
}

export function formatPaiseToDecimal(paise: bigint): string {
  const isNegative = paise < 0n;
  const abs = isNegative ? -paise : paise;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${isNegative ? '-' : ''}${whole.toString()}.${frac}`;
}

export const SignedMoneyAmountSchema = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const paise = parseDecimalToPaise(val, { allowNegative: true });
  if (paise === null || paise === 0n) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Amount must be a non-zero number with at most 2 decimal places',
    });
    return z.NEVER;
  }
  return formatPaiseToDecimal(paise);
});

export const PositiveMoneyAmountSchema = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const paise = parseDecimalToPaise(val, { allowNegative: false });
  if (paise === null || paise <= 0n) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Amount must be greater than 0 with at most 2 decimal places',
    });
    return z.NEVER;
  }
  return formatPaiseToDecimal(paise);
});

export const CustomerPhoneSchema = z
  .string()
  .trim()
  .transform((raw, ctx) => {
    const compact = raw.replace(/[\s()-]/g, '');
    let normalized = compact;
    if (/^\d{10}$/.test(compact)) {
      normalized = `+91${compact}`;
    } else if (/^91\d{10}$/.test(compact)) {
      normalized = `+${compact}`;
    }

    if (!/^\+[1-9][0-9]{6,14}$/.test(normalized)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Phone must be a valid 10-digit Indian mobile or E.164 number',
      });
      return z.NEVER;
    }

    return normalized;
  });

export const IsoDateOnlySchema = z
  .string()
  .trim()
  .regex(YYYY_MM_DD_RE, 'Date must be in YYYY-MM-DD format')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(year!, month! - 1, day!));
    return (
      dt.getUTCFullYear() === year && dt.getUTCMonth() === month! - 1 && dt.getUTCDate() === day
    );
  }, 'Invalid calendar date');

export const TransactionTypeSchema = z.enum([
  'CREDIT',
  'PAYMENT',
  'SALE',
  'ADJUSTMENT',
  'REVERSAL',
]);

export const CustomerSchema = z.object({
  id: z.string().uuid(),
  business_id: z.string().uuid(),
  name: z.string().min(1),
  name_normalized: z.string().min(1),
  phone: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
});

export const CustomerWithBalanceSchema = CustomerSchema.extend({
  balance: z.string(),
});

export const CreateCustomerBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Customer name is required')
      .max(120, 'Customer name must be at most 120 characters'),
    phone: CustomerPhoneSchema.nullable().optional(),
  })
  .strict();

export const UpdateCustomerBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Customer name cannot be empty')
      .max(120, 'Customer name must be at most 120 characters')
      .optional(),
    phone: CustomerPhoneSchema.nullable().optional(),
    archived: z.boolean().optional(),
    confirm_non_zero_balance: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) => data.name !== undefined || data.phone !== undefined || data.archived !== undefined,
    'At least one field (name, phone, or archived) must be provided',
  );

export const CustomerFilterSchema = z.enum(['all', 'due', 'settled', 'advance']);

export const CustomerSearchQuerySchema = z.object({
  q: z.string().trim().optional(),
  include_archived: z.enum(['true', 'false']).optional(),
  filter: CustomerFilterSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const CreateTransactionBodySchema = z
  .object({
    customer_id: z.string().uuid('Invalid customer_id').optional(),
    transaction_type: z.enum(['CREDIT', 'PAYMENT', 'SALE', 'ADJUSTMENT']),
    amount: SignedMoneyAmountSchema,
    description: z.string().trim().max(500).optional(),
    idempotency_key: z.string().trim().min(1, 'idempotency_key is required').max(128),
  })
  .strict()
  .superRefine((data, ctx) => {
    const paise = parseDecimalToPaise(data.amount, { allowNegative: true }) ?? 0n;

    if (data.transaction_type !== 'SALE' && !data.customer_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customer_id'],
        message: `customer_id is required for ${data.transaction_type}`,
      });
    }

    if (data.transaction_type !== 'ADJUSTMENT' && paise <= 0n) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount'],
        message: `Amount must be positive for ${data.transaction_type}`,
      });
    }

    if (
      data.transaction_type === 'ADJUSTMENT' &&
      (!data.description || data.description.length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['description'],
        message: 'Reason (description) is required for ADJUSTMENT',
      });
    }
  });

export const ReverseTransactionBodySchema = z
  .object({
    idempotency_key: z.string().trim().min(1, 'idempotency_key is required').max(128),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const TransactionListQuerySchema = z.object({
  customer_id: z.string().uuid().optional(),
  type: TransactionTypeSchema.optional(),
  from: IsoDateOnlySchema.optional(),
  to: IsoDateOnlySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const StatementQuerySchema = z.object({
  from: IsoDateOnlySchema.optional(),
  to: IsoDateOnlySchema.optional(),
});

export const DailyReportQuerySchema = z.object({
  date: IsoDateOnlySchema.optional(),
});

export const IsoMonthSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be in YYYY-MM format');

export const MonthlyReportQuerySchema = z.object({
  month: IsoMonthSchema.optional(),
});

export const TrendGranularitySchema = z.enum(['daily', 'monthly']);

export const TrendReportQuerySchema = z.object({
  granularity: TrendGranularitySchema.default('daily'),
});

export const StatementPdfQuerySchema = z.object({
  customer_id: z.string().uuid('Invalid customer_id'),
  from: IsoDateOnlySchema.optional(),
  to: IsoDateOnlySchema.optional(),
});

export const TransactionRecordSchema = z.object({
  id: z.string().uuid(),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid().nullable(),
  transaction_type: TransactionTypeSchema,
  amount: z.string(),
  description: z.string().nullable(),
  idempotency_key: z.string(),
  created_by: z.string().uuid(),
  created_at: z.string(),
  reverses_transaction_id: z.string().uuid().nullable(),
  customer_name: z.string().nullable().optional(),
  is_reversed: z.boolean().optional(),
});

export const LedgerEntrySchema = z.object({
  id: z.string().uuid(),
  business_id: z.string().uuid(),
  customer_id: z.string().uuid(),
  transaction_id: z.string().uuid(),
  payment_id: z.string().uuid().nullable(),
  entry_type: z.enum(['CREDIT', 'PAYMENT', 'ADJUSTMENT', 'REVERSAL']),
  amount: z.string(),
  created_at: z.string(),
});

export const DailySummarySchema = z.object({
  date: IsoDateOnlySchema,
  timezone: z.literal('Asia/Kolkata'),
  total_sales: z.string(),
  credit_added: z.string(),
  payments_collected: z.string(),
  total_outstanding: z.string(),
  transaction_count: z.number().int().nonnegative(),
});

export const MonthlyDayBreakdownSchema = z.object({
  date: IsoDateOnlySchema,
  total_sales: z.string(),
  credit_added: z.string(),
  payments_collected: z.string(),
  transaction_count: z.number().int().nonnegative(),
});

export const MonthlyReportSchema = z.object({
  month: IsoMonthSchema,
  timezone: z.literal('Asia/Kolkata'),
  total_sales: z.string(),
  credit_added: z.string(),
  payments_collected: z.string(),
  net_adjustments: z.string(),
  total_outstanding: z.string(),
  transaction_count: z.number().int().nonnegative(),
  days: z.array(MonthlyDayBreakdownSchema),
});

export const TrendPointSchema = z.object({
  period: z.string(),
  label: z.string(),
  total_sales: z.string(),
  credit_added: z.string(),
  payments_collected: z.string(),
});

export const TrendReportSchema = z.object({
  granularity: TrendGranularitySchema,
  timezone: z.literal('Asia/Kolkata'),
  points: z.array(TrendPointSchema),
});

export const OutstandingReportSchema = z.object({
  total_outstanding: z.string(),
  total_advance: z.string(),
  customers: z.array(CustomerWithBalanceSchema),
});

export type CustomerFilter = z.infer<typeof CustomerFilterSchema>;
export type TransactionType = z.infer<typeof TransactionTypeSchema>;
export type Customer = z.infer<typeof CustomerSchema>;
export type CustomerWithBalance = z.infer<typeof CustomerWithBalanceSchema>;
export type CreateCustomerBody = z.infer<typeof CreateCustomerBodySchema>;
export type UpdateCustomerBody = z.infer<typeof UpdateCustomerBodySchema>;
export type CreateTransactionBody = z.infer<typeof CreateTransactionBodySchema>;
export type ReverseTransactionBody = z.infer<typeof ReverseTransactionBodySchema>;
export type TransactionRecord = z.infer<typeof TransactionRecordSchema>;
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;
export type DailySummary = z.infer<typeof DailySummarySchema>;
export type MonthlyDayBreakdown = z.infer<typeof MonthlyDayBreakdownSchema>;
export type MonthlyReport = z.infer<typeof MonthlyReportSchema>;
export type TrendGranularity = z.infer<typeof TrendGranularitySchema>;
export type TrendPoint = z.infer<typeof TrendPointSchema>;
export type TrendReport = z.infer<typeof TrendReportSchema>;
export type OutstandingReport = z.infer<typeof OutstandingReportSchema>;
