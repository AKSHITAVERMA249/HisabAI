import type { PoolClient } from 'pg';
import {
  formatPaiseToDecimal,
  parseDecimalToPaise,
  type BusinessRole,
  type CustomerMonthlyMilkTotal,
  type DairyDailySummary,
  type DairySettings,
  type MilkFatSnfRate,
  type MilkRate,
  type MilkRecord,
  type MilkSession,
  type SettlementRecord,
} from '@hisabai/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike, type DbQueryable } from '../../services/auditLog.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import {
  getIstDateString,
  getIstDayRangeUtc,
  getIstMonthRangeUtc,
  getIstMonthString,
} from '../khata/normalize.js';

export interface DairyActorContext {
  businessId: string;
  actorId: string;
  role: BusinessRole;
}

export interface DairyServiceDeps {
  pool: DbPoolLike;
  ledgerService: ReturnType<typeof createLedgerService>;
  now?: () => Date;
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function assertManagerOrOwner(role: BusinessRole, message: string) {
  if (role !== 'owner' && role !== 'manager') {
    throw new AppError(403, 'FORBIDDEN', message);
  }
}

export function computeMilkTotalAmount(quantityLitres: string, rate: string): string {
  const qtyScaled = parseDecimalToPaise(quantityLitres, { allowNegative: false });
  const rateScaled = parseDecimalToPaise(rate, { allowNegative: false });
  if (qtyScaled === null || qtyScaled <= 0n || rateScaled === null || rateScaled <= 0n) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid milk quantity or rate');
  }
  // Exact fixed-point multiplication: (qty * 100) * (rate * 100) / 100 rounded half-up
  const totalPaise = (qtyScaled * rateScaled + 50n) / 100n;
  return formatPaiseToDecimal(totalPaise);
}

export function createDairyService(deps: DairyServiceDeps) {
  const { pool, ledgerService } = deps;
  const nowFn = deps.now ?? (() => new Date());

  async function resolveEffectiveRate(
    executor: DbQueryable,
    params: {
      businessId: string;
      recordDate: string;
      fat?: string | null;
      snf?: string | null;
      explicitRate?: string;
    },
  ): Promise<{ rate: string; source: 'explicit' | 'fat_snf_chart' | 'flat_rate' }> {
    if (params.explicitRate) {
      return { rate: params.explicitRate, source: 'explicit' };
    }

    if (params.fat !== undefined && params.fat !== null) {
      const chartRes = await executor.query<{ rate: string }>(
        `SELECT rate::numeric(8,2)::text AS rate
         FROM public.milk_fat_snf_rates
         WHERE business_id = $1
           AND effective_from <= $2::date
           AND $3::numeric(4,2) BETWEEN min_fat AND max_fat
           AND ($4::numeric(4,2) IS NULL OR $4::numeric(4,2) BETWEEN min_snf AND max_snf)
         ORDER BY effective_from DESC, created_at DESC
         LIMIT 1`,
        [params.businessId, params.recordDate, params.fat, params.snf ?? null],
      );
      if (chartRes.rows[0]) {
        return { rate: chartRes.rows[0].rate, source: 'fat_snf_chart' };
      }
    }

    const rateRes = await executor.query<{ rate: string }>(
      `SELECT rate::numeric(8,2)::text AS rate
       FROM public.milk_rates
       WHERE business_id = $1
         AND effective_from <= $2::date
       ORDER BY effective_from DESC, created_at DESC
       LIMIT 1`,
      [params.businessId, params.recordDate],
    );

    if (!rateRes.rows[0]) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `No milk rate configured for date ${params.recordDate}`,
      );
    }

    return { rate: rateRes.rows[0].rate, source: 'flat_rate' };
  }

  async function selectMilkRecordById(
    executor: DbQueryable,
    businessId: string,
    recordId: string,
  ): Promise<MilkRecord | null> {
    const res = await executor.query<MilkRecord>(
      `SELECT
         mr.id,
         mr.business_id,
         mr.customer_id,
         c.name AS customer_name,
         mr.record_date::text AS record_date,
         mr.session,
         mr.quantity_litres::numeric(8,2)::text AS quantity_litres,
         mr.fat::numeric(4,2)::text AS fat,
         mr.snf::numeric(4,2)::text AS snf,
         mr.rate::numeric(8,2)::text AS rate,
         mr.total_amount::numeric(14,2)::text AS total_amount,
         mr.allow_multiple,
         mr.idempotency_key,
         mr.created_by,
         mr.created_at::text AS created_at
       FROM public.milk_records mr
       INNER JOIN public.customers c
         ON c.business_id = mr.business_id
        AND c.id = mr.customer_id
       WHERE mr.business_id = $1
         AND mr.id = $2
       LIMIT 1`,
      [businessId, recordId],
    );
    return res.rows[0] ?? null;
  }

  async function selectSettlementById(
    executor: DbQueryable,
    businessId: string,
    settlementId: string,
  ): Promise<SettlementRecord | null> {
    const res = await executor.query<SettlementRecord>(
      `SELECT
         s.id,
         s.business_id,
         s.customer_id,
         c.name AS customer_name,
         s.period_start::text AS period_start,
         s.period_end::text AS period_end,
         s.total_milk_amount::numeric(14,2)::text AS total_milk_amount,
         s.advances::numeric(14,2)::text AS advances,
         s.deductions::numeric(14,2)::text AS deductions,
         s.net_payable::numeric(14,2)::text AS net_payable,
         s.status,
         s.idempotency_key,
         s.milk_ledger_transaction_id,
         s.deduction_ledger_transaction_id,
         s.reversal_transaction_id,
         s.deduction_reversal_transaction_id,
         s.reversed_at::text AS reversed_at,
         s.reversed_by,
         s.reversal_reason,
         s.created_by,
         s.created_at::text AS created_at
       FROM public.settlements s
       INNER JOIN public.customers c
         ON c.business_id = s.business_id
        AND c.id = s.customer_id
       WHERE s.business_id = $1
         AND s.id = $2
       LIMIT 1`,
      [businessId, settlementId],
    );
    return res.rows[0] ?? null;
  }

  return {
    async getSettings(businessId: string): Promise<DairySettings> {
      const res = await pool.query<DairySettings>(
        `SELECT
           business_id,
           allow_multiple_entries_per_session,
           updated_at::text AS updated_at
         FROM public.business_dairy_settings
         WHERE business_id = $1
         LIMIT 1`,
        [businessId],
      );
      return (
        res.rows[0] ?? {
          business_id: businessId,
          allow_multiple_entries_per_session: false,
          updated_at: nowFn().toISOString(),
        }
      );
    },

    async updateSettings(
      ctx: DairyActorContext,
      allowMultipleEntriesPerSession: boolean,
    ): Promise<DairySettings> {
      assertManagerOrOwner(ctx.role, 'Only owner or manager can update dairy settings');
      const nowIso = nowFn().toISOString();
      const res = await pool.query<DairySettings>(
        `INSERT INTO public.business_dairy_settings (
           business_id,
           allow_multiple_entries_per_session,
           updated_at
         )
         VALUES ($1, $2, $3)
         ON CONFLICT (business_id) DO UPDATE
         SET
           allow_multiple_entries_per_session = EXCLUDED.allow_multiple_entries_per_session,
           updated_at = EXCLUDED.updated_at
         RETURNING
           business_id,
           allow_multiple_entries_per_session,
           updated_at::text AS updated_at`,
        [ctx.businessId, allowMultipleEntriesPerSession, nowIso],
      );

      await writeAuditLog(pool, {
        businessId: ctx.businessId,
        actorId: ctx.actorId,
        action: 'dairy.settings_updated',
        resourceType: 'business_dairy_settings',
        resourceId: ctx.businessId,
        metadata: {
          allow_multiple_entries_per_session: allowMultipleEntriesPerSession,
        },
      });

      return res.rows[0]!;
    },

    async setRate(
      ctx: DairyActorContext,
      input: { rate: string; effectiveFrom: string },
    ): Promise<MilkRate> {
      assertManagerOrOwner(ctx.role, 'Only owner or manager can configure milk rates');
      const res = await pool.query<MilkRate>(
        `INSERT INTO public.milk_rates (
           business_id,
           rate,
           effective_from,
           created_by
         )
         VALUES ($1, $2, $3::date, $4)
         RETURNING
           id,
           business_id,
           rate::numeric(8,2)::text AS rate,
           effective_from::text AS effective_from,
           created_by,
           created_at::text AS created_at`,
        [ctx.businessId, input.rate, input.effectiveFrom, ctx.actorId],
      );

      const rateRow = res.rows[0]!;
      await writeAuditLog(pool, {
        businessId: ctx.businessId,
        actorId: ctx.actorId,
        action: 'dairy.rate_created',
        resourceType: 'milk_rate',
        resourceId: rateRow.id,
        metadata: {
          rate: rateRow.rate,
          effective_from: rateRow.effective_from,
        },
      });

      return rateRow;
    },

    async listRates(businessId: string): Promise<MilkRate[]> {
      const res = await pool.query<MilkRate>(
        `SELECT
           id,
           business_id,
           rate::numeric(8,2)::text AS rate,
           effective_from::text AS effective_from,
           created_by,
           created_at::text AS created_at
         FROM public.milk_rates
         WHERE business_id = $1
         ORDER BY effective_from DESC, created_at DESC`,
        [businessId],
      );
      return res.rows;
    },

    async addFatSnfRate(
      ctx: DairyActorContext,
      input: {
        minFat: string;
        maxFat: string;
        minSnf: string;
        maxSnf: string;
        rate: string;
        effectiveFrom: string;
      },
    ): Promise<MilkFatSnfRate> {
      assertManagerOrOwner(ctx.role, 'Only owner or manager can configure fat/SNF rates');
      const res = await pool.query<MilkFatSnfRate>(
        `INSERT INTO public.milk_fat_snf_rates (
           business_id,
           min_fat,
           max_fat,
           min_snf,
           max_snf,
           rate,
           effective_from,
           created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)
         RETURNING
           id,
           business_id,
           min_fat::numeric(4,2)::text AS min_fat,
           max_fat::numeric(4,2)::text AS max_fat,
           min_snf::numeric(4,2)::text AS min_snf,
           max_snf::numeric(4,2)::text AS max_snf,
           rate::numeric(8,2)::text AS rate,
           effective_from::text AS effective_from,
           created_by,
           created_at::text AS created_at`,
        [
          ctx.businessId,
          input.minFat,
          input.maxFat,
          input.minSnf,
          input.maxSnf,
          input.rate,
          input.effectiveFrom,
          ctx.actorId,
        ],
      );

      const chartRow = res.rows[0]!;
      await writeAuditLog(pool, {
        businessId: ctx.businessId,
        actorId: ctx.actorId,
        action: 'dairy.fat_snf_rate_created',
        resourceType: 'milk_fat_snf_rate',
        resourceId: chartRow.id,
        metadata: {
          min_fat: chartRow.min_fat,
          max_fat: chartRow.max_fat,
          rate: chartRow.rate,
          effective_from: chartRow.effective_from,
        },
      });
      return chartRow;
    },

    async listFatSnfRates(businessId: string): Promise<MilkFatSnfRate[]> {
      const res = await pool.query<MilkFatSnfRate>(
        `SELECT
           id,
           business_id,
           min_fat::numeric(4,2)::text AS min_fat,
           max_fat::numeric(4,2)::text AS max_fat,
           min_snf::numeric(4,2)::text AS min_snf,
           max_snf::numeric(4,2)::text AS max_snf,
           rate::numeric(8,2)::text AS rate,
           effective_from::text AS effective_from,
           created_by,
           created_at::text AS created_at
         FROM public.milk_fat_snf_rates
         WHERE business_id = $1
         ORDER BY effective_from DESC, min_fat ASC, created_at DESC`,
        [businessId],
      );
      return res.rows;
    },

    async previewRateAndTotal(params: {
      businessId: string;
      recordDate?: string;
      quantityLitres: string;
      fat?: string | null;
      snf?: string | null;
    }): Promise<{ recordDate: string; rate: string; totalAmount: string; source: string }> {
      const recordDate = params.recordDate ?? getIstDateString(nowFn());
      const resolved = await resolveEffectiveRate(pool, {
        businessId: params.businessId,
        recordDate,
        fat: params.fat,
        snf: params.snf,
      });
      const totalAmount = computeMilkTotalAmount(params.quantityLitres, resolved.rate);
      return {
        recordDate,
        rate: resolved.rate,
        totalAmount,
        source: resolved.source,
      };
    },

    /**
     * Records a milk entry independently of ledger_entries.
     * Enforces business_type = 'dairy', idempotency_key, and single-entry-per-session
     * uniqueness unless business_dairy_settings.allow_multiple_entries_per_session is true.
     */
    async recordMilk(
      ctx: DairyActorContext,
      input: {
        customerId: string;
        recordDate?: string;
        session: MilkSession;
        quantityLitres: string;
        fat?: string | null;
        snf?: string | null;
        rate?: string;
        idempotencyKey: string;
      },
    ): Promise<{ record: MilkRecord; deduplicated: boolean }> {
      const recordDate = input.recordDate ?? getIstDateString(nowFn());
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const existingRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.milk_records
           WHERE business_id = $1
             AND idempotency_key = $2
           LIMIT 1`,
          [ctx.businessId, input.idempotencyKey],
        );
        if (existingRes.rows[0]) {
          const existing = await selectMilkRecordById(
            client,
            ctx.businessId,
            existingRes.rows[0].id,
          );
          await client.query('COMMIT');
          return { record: existing!, deduplicated: true };
        }

        const bizCustRes = await client.query<{
          business_type: string;
          archived_at: string | null;
          allow_multiple_entries_per_session: boolean | null;
        }>(
          `SELECT
             b.business_type,
             c.archived_at::text AS archived_at,
             s.allow_multiple_entries_per_session
           FROM public.businesses b
           INNER JOIN public.customers c
             ON c.business_id = b.id
            AND c.id = $2
           LEFT JOIN public.business_dairy_settings s
             ON s.business_id = b.id
           WHERE b.id = $1
           LIMIT 1`,
          [ctx.businessId, input.customerId],
        );

        const meta = bizCustRes.rows[0];
        if (!meta) {
          throw new AppError(404, 'NOT_FOUND', 'Customer not found in this business');
        }
        if (meta.business_type !== 'dairy') {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Dairy endpoints are only available for dairy businesses',
          );
        }
        if (meta.archived_at !== null) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Cannot record milk for an archived customer',
          );
        }

        const resolvedRate = await resolveEffectiveRate(client, {
          businessId: ctx.businessId,
          recordDate,
          fat: input.fat,
          snf: input.snf,
          explicitRate: input.rate,
        });
        const totalAmount = computeMilkTotalAmount(input.quantityLitres, resolvedRate.rate);
        const allowMultiple = Boolean(meta.allow_multiple_entries_per_session);

        const insertedRes = await client.query<{ id: string }>(
          `INSERT INTO public.milk_records (
             business_id,
             customer_id,
             record_date,
             session,
             quantity_litres,
             fat,
             snf,
             rate,
             total_amount,
             allow_multiple,
             idempotency_key,
             created_by
           )
           VALUES ($1, $2, $3::date, $4::public.milk_session, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            ctx.businessId,
            input.customerId,
            recordDate,
            input.session,
            input.quantityLitres,
            input.fat ?? null,
            input.snf ?? null,
            resolvedRate.rate,
            totalAmount,
            allowMultiple,
            input.idempotencyKey,
            ctx.actorId,
          ],
        );

        const created = await selectMilkRecordById(client, ctx.businessId, insertedRes.rows[0]!.id);
        await client.query('COMMIT');
        return { record: created!, deduplicated: false };
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        if (isPgUniqueViolation(error)) {
          const retry = await pool.query<{ id: string }>(
            `SELECT id
             FROM public.milk_records
             WHERE business_id = $1 AND idempotency_key = $2
             LIMIT 1`,
            [ctx.businessId, input.idempotencyKey],
          );
          if (retry.rows[0]) {
            const existing = await selectMilkRecordById(pool, ctx.businessId, retry.rows[0].id);
            if (existing) {
              return { record: existing, deduplicated: true };
            }
          }
          const constraint =
            typeof error === 'object' && error !== null && 'constraint' in error
              ? String((error as { constraint?: unknown }).constraint ?? '')
              : '';
          if (constraint.includes('idx_milk_records_unique_session')) {
            throw new AppError(
              409,
              'CONFLICT',
              `Milk entry already exists for ${recordDate} (${input.session})`,
            );
          }
          throw new AppError(409, 'CONFLICT', 'Duplicate milk record');
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async listRecords(
      businessId: string,
      filters: {
        date?: string;
        from?: string;
        to?: string;
        session?: MilkSession;
        customerId?: string;
        recordIds?: string[];
      } = {},
    ): Promise<MilkRecord[]> {
      const conditions: string[] = ['mr.business_id = $1'];
      const values: unknown[] = [businessId];

      if (filters.date) {
        values.push(filters.date);
        conditions.push(`mr.record_date = $${values.length}::date`);
      }
      if (filters.from) {
        values.push(filters.from);
        conditions.push(`mr.record_date >= $${values.length}::date`);
      }
      if (filters.to) {
        values.push(filters.to);
        conditions.push(`mr.record_date <= $${values.length}::date`);
      }
      if (filters.session) {
        values.push(filters.session);
        conditions.push(`mr.session = $${values.length}::public.milk_session`);
      }
      if (filters.customerId) {
        values.push(filters.customerId);
        conditions.push(`mr.customer_id = $${values.length}`);
      }

      if (filters.recordIds) {
        values.push(filters.recordIds);
        conditions.push(`mr.id = ANY($${values.length}::uuid[])`);
      }

      const res = await pool.query<MilkRecord>(
        `SELECT
           mr.id,
           mr.business_id,
           mr.customer_id,
           c.name AS customer_name,
           mr.record_date::text AS record_date,
           mr.session,
           mr.quantity_litres::numeric(8,2)::text AS quantity_litres,
           mr.fat::numeric(4,2)::text AS fat,
           mr.snf::numeric(4,2)::text AS snf,
           mr.rate::numeric(8,2)::text AS rate,
           mr.total_amount::numeric(14,2)::text AS total_amount,
           mr.allow_multiple,
           mr.idempotency_key,
           mr.created_by,
           mr.created_at::text AS created_at
         FROM public.milk_records mr
         INNER JOIN public.customers c
           ON c.business_id = mr.business_id
          AND c.id = mr.customer_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY mr.record_date DESC, mr.session ASC, mr.created_at DESC, mr.id DESC
         ${filters.recordIds ? '' : 'LIMIT 500'}`,
        values,
      );
      return res.rows;
    },

    async getDailyCollection(businessId: string, dateInput?: string): Promise<DairyDailySummary> {
      const date = dateInput ?? getIstDateString(nowFn());
      const res = await pool.query<{
        morning_litres: string;
        morning_amount: string;
        evening_litres: string;
        evening_amount: string;
        total_litres: string;
        total_amount: string;
        record_count: number;
        customer_count: number;
      }>(
        `SELECT
           COALESCE(SUM(CASE WHEN session = 'morning' THEN quantity_litres ELSE 0 END), 0)::numeric(14,2)::text AS morning_litres,
           COALESCE(SUM(CASE WHEN session = 'morning' THEN total_amount ELSE 0 END), 0)::numeric(14,2)::text AS morning_amount,
           COALESCE(SUM(CASE WHEN session = 'evening' THEN quantity_litres ELSE 0 END), 0)::numeric(14,2)::text AS evening_litres,
           COALESCE(SUM(CASE WHEN session = 'evening' THEN total_amount ELSE 0 END), 0)::numeric(14,2)::text AS evening_amount,
           COALESCE(SUM(quantity_litres), 0)::numeric(14,2)::text AS total_litres,
           COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS total_amount,
           COUNT(*)::int AS record_count,
           COUNT(DISTINCT customer_id)::int AS customer_count
         FROM public.milk_records
         WHERE business_id = $1
           AND record_date = $2::date`,
        [businessId, date],
      );

      const row = res.rows[0]!;
      return {
        date,
        timezone: 'Asia/Kolkata',
        ...row,
      };
    },

    async getCustomerMonthlyTotals(
      businessId: string,
      monthInput?: string,
    ): Promise<{
      month: string;
      period_start: string;
      period_end: string;
      customers: CustomerMonthlyMilkTotal[];
    }> {
      const month = monthInput ?? getIstMonthString(nowFn());
      const { dates } = getIstMonthRangeUtc(month);
      const periodStart = dates[0]!;
      const periodEnd = dates[dates.length - 1]!;

      const res = await pool.query<CustomerMonthlyMilkTotal>(
        `SELECT
           c.id AS customer_id,
           c.name AS customer_name,
           COALESCE(SUM(CASE WHEN mr.session = 'morning' THEN mr.quantity_litres ELSE 0 END), 0)::numeric(14,2)::text AS morning_litres,
           COALESCE(SUM(CASE WHEN mr.session = 'evening' THEN mr.quantity_litres ELSE 0 END), 0)::numeric(14,2)::text AS evening_litres,
           COALESCE(SUM(mr.quantity_litres), 0)::numeric(14,2)::text AS total_litres,
           COALESCE(SUM(mr.total_amount), 0)::numeric(14,2)::text AS total_amount,
           COUNT(mr.id)::int AS entry_count
         FROM public.customers c
         LEFT JOIN public.milk_records mr
           ON mr.business_id = c.business_id
          AND mr.customer_id = c.id
          AND mr.record_date >= $2::date
          AND mr.record_date <= $3::date
         WHERE c.business_id = $1
           AND c.archived_at IS NULL
         GROUP BY c.id, c.name
         HAVING COUNT(mr.id) > 0
         ORDER BY COALESCE(SUM(mr.total_amount), 0) DESC, c.name ASC`,
        [businessId, periodStart, periodEnd],
      );

      return {
        month,
        period_start: periodStart,
        period_end: periodEnd,
        customers: res.rows,
      };
    },

    /**
     * Monthly dairy settlement calculation and Khata ledger integration:
     *
     * 1. `total_milk_amount` = exact sum of `milk_records.total_amount` in `[period_start, period_end]`.
     * 2. Advances within `[period_start, period_end]` (IST boundaries):
     *    - Non-settlement `CREDIT` transactions (`+amount` in ledger_entries) represent cash advances
     *      or cattle feed udhaar given to the dairy member.
     *    - Non-settlement `PAYMENT` transactions (`-amount` in ledger_entries) represent cash repaid
     *      by the member toward those advances prior to settlement.
     *    - Already-reversed entries (`REVERSAL` / target reversed by `REVERSAL`) cancel out naturally,
     *      and any prior settlement transactions (`settlements.*_ledger_transaction_id`) are excluded.
     *    - `advances = max(0, SUM(non-settlement CREDIT) - SUM(non-settlement PAYMENT))`.
     * 3. `net_payable = total_milk_amount - advances - deductions`.
     * 4. Writes to `ledger_entries` ONLY through `ledgerService`:
     *    - `ledgerService.recordPayment` (-total_milk_amount) credits the member's khata for milk supplied.
     *    - If `deductions > 0`, `ledgerService.adjust` (+deductions) records settlement deductions.
     *    - Net effect on member balance = `-total_milk_amount + deductions`. Combined with prior
     *      `+advances` already in the khata, final balance becomes `-net_payable`.
     */
    async generateSettlement(
      ctx: DairyActorContext,
      input: {
        customerId: string;
        periodStart: string;
        periodEnd: string;
        deductions: string;
        idempotencyKey: string;
      },
    ): Promise<{ settlement: SettlementRecord; deduplicated: boolean }> {
      assertManagerOrOwner(ctx.role, 'Only owner or manager can generate dairy settlements');
      if (input.periodEnd < input.periodStart) {
        throw new AppError(400, 'VALIDATION_ERROR', 'period_end must be on or after period_start');
      }

      const client: PoolClient = await pool.connect();

      try {
        await client.query('BEGIN');

        const custRes = await client.query<{ id: string }>(
          `SELECT c.id
           FROM public.customers c
           INNER JOIN public.businesses b ON b.id = c.business_id
           WHERE c.business_id = $1
             AND c.id = $2
             AND b.business_type = 'dairy'
           FOR UPDATE OF c`,
          [ctx.businessId, input.customerId],
        );
        if (!custRes.rows[0]) {
          throw new AppError(404, 'NOT_FOUND', 'Dairy customer not found');
        }

        const existingIdem = await client.query<{ id: string }>(
          `SELECT id
           FROM public.settlements
           WHERE business_id = $1
             AND idempotency_key = $2
           LIMIT 1`,
          [ctx.businessId, input.idempotencyKey],
        );
        if (existingIdem.rows[0]) {
          const existing = await selectSettlementById(
            client,
            ctx.businessId,
            existingIdem.rows[0].id,
          );
          await client.query('COMMIT');
          return { settlement: existing!, deduplicated: true };
        }

        const activePeriodRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.settlements
           WHERE business_id = $1
             AND customer_id = $2
             AND period_end >= $3::date
             AND period_start <= $4::date
             AND status = 'generated'
           LIMIT 1`,
          [ctx.businessId, input.customerId, input.periodStart, input.periodEnd],
        );
        if (activePeriodRes.rows[0]) {
          throw new AppError(
            409,
            'CONFLICT',
            'Settlement overlaps an existing settlement for this customer; reverse it to regenerate',
          );
        }

        const milkSumRes = await client.query<{
          total_milk_amount: string;
          record_ids: string[] | null;
        }>(
          `SELECT COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS total_milk_amount,
                  array_agg(id) AS record_ids
           FROM public.milk_records
           WHERE business_id = $1
             AND customer_id = $2
             AND record_date >= $3::date
             AND record_date <= $4::date`,
          [ctx.businessId, input.customerId, input.periodStart, input.periodEnd],
        );

        const totalMilkStr = milkSumRes.rows[0]?.total_milk_amount ?? '0.00';
        const totalMilkPaise = parseDecimalToPaise(totalMilkStr, { allowNegative: false }) ?? 0n;
        if (totalMilkPaise <= 0n) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Cannot generate settlement with zero milk records in this period',
          );
        }

        const periodStartUtc = getIstDayRangeUtc(input.periodStart).startUtc;
        const periodEndUtc = getIstDayRangeUtc(input.periodEnd).endUtc;

        const advancesRes = await client.query<{ net_advances: string }>(
          `SELECT
             GREATEST(
               COALESCE(SUM(
                 CASE
                   WHEN t.transaction_type IN ('CREDIT', 'PAYMENT')
                    AND NOT EXISTS (
                      SELECT 1
                      FROM public.settlements st
                      WHERE st.business_id = t.business_id
                        AND (
                          st.milk_ledger_transaction_id = t.id
                          OR st.deduction_ledger_transaction_id = t.id
                          OR st.reversal_transaction_id = t.id
                          OR st.deduction_reversal_transaction_id = t.id
                        )
                    )
                    AND NOT EXISTS (
                      SELECT 1
                      FROM public.transactions rev
                      WHERE rev.business_id = t.business_id
                        AND rev.reverses_transaction_id = t.id
                    )
                   THEN le.amount
                   ELSE 0
                 END
               ), 0),
               0
             )::numeric(14,2)::text AS net_advances
           FROM public.ledger_entries le
           INNER JOIN public.transactions t
             ON t.business_id = le.business_id
            AND t.id = le.transaction_id
           WHERE le.business_id = $1
             AND le.customer_id = $2
             AND le.created_at >= $3::timestamptz
             AND le.created_at < $4::timestamptz`,
          [ctx.businessId, input.customerId, periodStartUtc, periodEndUtc],
        );

        const advancesStr = advancesRes.rows[0]?.net_advances ?? '0.00';
        const advancesPaise = parseDecimalToPaise(advancesStr, { allowNegative: false }) ?? 0n;
        const deductionsPaise =
          parseDecimalToPaise(input.deductions, { allowNegative: false }) ?? 0n;
        const netPayablePaise = totalMilkPaise - advancesPaise - deductionsPaise;

        const periodLabel = `${input.periodStart} to ${input.periodEnd}`;
        const milkTxResult = await ledgerService.recordPayment(ctx, {
          customerId: input.customerId,
          amount: totalMilkStr,
          description: `Dairy milk settlement (${periodLabel})`,
          idempotencyKey: `dairy:settle:milk:${input.idempotencyKey}`,
          client,
        });

        let deductionTxId: string | null = null;
        if (deductionsPaise > 0n) {
          const deductionTxResult = await ledgerService.adjust(ctx, {
            customerId: input.customerId,
            amount: formatPaiseToDecimal(deductionsPaise),
            reason: `Dairy settlement deductions (${periodLabel})`,
            idempotencyKey: `dairy:settle:ded:${input.idempotencyKey}`,
            client,
          });
          deductionTxId = deductionTxResult.transaction.id;
        }

        const insertedRes = await client.query<{ id: string }>(
          `INSERT INTO public.settlements (
             business_id,
             customer_id,
             period_start,
             period_end,
             total_milk_amount,
             advances,
             deductions,
             net_payable,
             status,
             idempotency_key,
             milk_ledger_transaction_id,
             deduction_ledger_transaction_id,
             created_by,
             milk_record_ids
           )
           VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, 'generated', $9, $10, $11, $12, $13)
           RETURNING id`,
          [
            ctx.businessId,
            input.customerId,
            input.periodStart,
            input.periodEnd,
            formatPaiseToDecimal(totalMilkPaise),
            formatPaiseToDecimal(advancesPaise),
            formatPaiseToDecimal(deductionsPaise),
            formatPaiseToDecimal(netPayablePaise),
            input.idempotencyKey,
            milkTxResult.transaction.id,
            deductionTxId,
            ctx.actorId,
            milkSumRes.rows[0]?.record_ids,
          ],
        );

        const settlementId = insertedRes.rows[0]!.id;
        await writeAuditLog(client, {
          businessId: ctx.businessId,
          actorId: ctx.actorId,
          action: 'dairy.settlement_generated',
          resourceType: 'settlement',
          resourceId: settlementId,
          metadata: {
            customer_id: input.customerId,
            period_start: input.periodStart,
            period_end: input.periodEnd,
            total_milk_amount: formatPaiseToDecimal(totalMilkPaise),
            advances: formatPaiseToDecimal(advancesPaise),
            deductions: formatPaiseToDecimal(deductionsPaise),
            net_payable: formatPaiseToDecimal(netPayablePaise),
          },
        });

        const settlement = await selectSettlementById(client, ctx.businessId, settlementId);
        await client.query('COMMIT');
        return { settlement: settlement!, deduplicated: false };
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        if (isPgUniqueViolation(error)) {
          throw new AppError(
            409,
            'CONFLICT',
            'Settlement already exists for this customer and period',
          );
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async reverseSettlement(
      ctx: DairyActorContext,
      input: {
        settlementId: string;
        reason?: string;
        idempotencyKey: string;
      },
    ): Promise<SettlementRecord> {
      assertManagerOrOwner(ctx.role, 'Only owner or manager can reverse dairy settlements');
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const sRes = await client.query<{
          id: string;
          status: 'generated' | 'reversed';
          milk_ledger_transaction_id: string;
          deduction_ledger_transaction_id: string | null;
        }>(
          `SELECT
             id,
             status,
             milk_ledger_transaction_id,
             deduction_ledger_transaction_id
           FROM public.settlements
           WHERE business_id = $1
             AND id = $2
           FOR UPDATE`,
          [ctx.businessId, input.settlementId],
        );

        const row = sRes.rows[0];
        if (!row) {
          throw new AppError(404, 'NOT_FOUND', 'Settlement not found');
        }
        if (row.status === 'reversed') {
          throw new AppError(409, 'CONFLICT', 'Settlement has already been reversed');
        }

        const reason = input.reason?.trim() || 'Settlement correction reversal';
        const milkRev = await ledgerService.reverse(ctx, {
          transactionId: row.milk_ledger_transaction_id,
          idempotencyKey: `dairy:settle:rev:milk:${input.idempotencyKey}`,
          reason,
          client,
        });

        let dedRevId: string | null = null;
        if (row.deduction_ledger_transaction_id) {
          const dedRev = await ledgerService.reverse(ctx, {
            transactionId: row.deduction_ledger_transaction_id,
            idempotencyKey: `dairy:settle:rev:ded:${input.idempotencyKey}`,
            reason,
            client,
          });
          dedRevId = dedRev.transaction.id;
        }

        const nowIso = nowFn().toISOString();
        await client.query(
          `UPDATE public.settlements
           SET
             status = 'reversed',
             reversal_transaction_id = $3,
             deduction_reversal_transaction_id = $4,
             reversed_at = $5,
             reversed_by = $6,
             reversal_reason = $7
           WHERE business_id = $1
             AND id = $2`,
          [ctx.businessId, row.id, milkRev.transaction.id, dedRevId, nowIso, ctx.actorId, reason],
        );

        await writeAuditLog(client, {
          businessId: ctx.businessId,
          actorId: ctx.actorId,
          action: 'dairy.settlement_reversed',
          resourceType: 'settlement',
          resourceId: row.id,
          metadata: {
            reason,
            reversal_transaction_id: milkRev.transaction.id,
          },
        });

        const updated = await selectSettlementById(client, ctx.businessId, row.id);
        await client.query('COMMIT');
        return updated!;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async listSettlements(businessId: string, customerId?: string): Promise<SettlementRecord[]> {
      const values: unknown[] = [businessId];
      let customerClause = '';
      if (customerId) {
        values.push(customerId);
        customerClause = 'AND s.customer_id = $2';
      }

      const res = await pool.query<SettlementRecord>(
        `SELECT
           s.id,
           s.business_id,
           s.customer_id,
           c.name AS customer_name,
           s.period_start::text AS period_start,
           s.period_end::text AS period_end,
           s.total_milk_amount::numeric(14,2)::text AS total_milk_amount,
           s.advances::numeric(14,2)::text AS advances,
           s.deductions::numeric(14,2)::text AS deductions,
           s.net_payable::numeric(14,2)::text AS net_payable,
           s.status,
           s.idempotency_key,
           s.milk_ledger_transaction_id,
           s.deduction_ledger_transaction_id,
           s.reversal_transaction_id,
           s.deduction_reversal_transaction_id,
           s.reversed_at::text AS reversed_at,
           s.reversed_by,
           s.reversal_reason,
           s.created_by,
           s.created_at::text AS created_at
         FROM public.settlements s
         INNER JOIN public.customers c
           ON c.business_id = s.business_id
          AND c.id = s.customer_id
         WHERE s.business_id = $1
           ${customerClause}
         ORDER BY s.period_end DESC, s.created_at DESC
         LIMIT 200`,
        values,
      );
      return res.rows;
    },

    async getSettlementWithRecords(businessId: string, settlementId: string) {
      const settlement = await selectSettlementById(pool, businessId, settlementId);
      if (!settlement) {
        throw new AppError(404, 'NOT_FOUND', 'Settlement not found');
      }
      const snapshot = await pool.query<{ milk_record_ids: string[] | null }>(
        'SELECT milk_record_ids FROM public.settlements WHERE business_id = $1 AND id = $2',
        [businessId, settlementId],
      );
      const ids = snapshot.rows[0]?.milk_record_ids;
      const records = ids
        ? await this.listRecords(businessId, { customerId: settlement.customer_id, recordIds: ids })
        : [];
      return { settlement, records };
    },
  };
}
