import type { PoolClient } from 'pg';
import {
  formatPaiseToDecimal,
  parseDecimalToPaise,
  type CustomerWithBalance,
  type DailySummary,
  type LedgerEntry,
  type MonthlyDayBreakdown,
  type MonthlyReport,
  type OutstandingReport,
  type TransactionRecord,
  type TransactionType,
  type TrendGranularity,
  type TrendPoint,
  type TrendReport,
} from '@hisabai/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike, type DbQueryable } from '../../services/auditLog.js';
import type { KhataActorContext } from './customerService.js';
import {
  getIstDateString,
  getIstDayRangeUtc,
  getIstMonthRangeUtc,
  getIstMonthString,
  getRecentIstDates,
  getRecentIstMonths,
} from './normalize.js';

export interface LedgerServiceDeps {
  pool: DbPoolLike;
  maxTransactionAmountInr?: number;
  now?: () => Date;
}

export interface TransactionWriteResult {
  transaction: TransactionRecord;
  ledgerEntry: LedgerEntry | null;
  balance: string | null;
  deduplicated: boolean;
}

export interface StatementEntry {
  id: string;
  transaction_id: string;
  entry_type: 'CREDIT' | 'PAYMENT' | 'ADJUSTMENT' | 'REVERSAL';
  amount: string;
  description: string | null;
  created_at: string;
}

export interface CustomerStatementResult {
  customer_id: string;
  from: string | null;
  to: string | null;
  timezone: 'Asia/Kolkata';
  opening_balance: string;
  closing_balance: string;
  current_balance: string;
  entries: StatementEntry[];
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

async function computeCustomerBalance(
  executor: DbQueryable,
  businessId: string,
  customerId: string,
): Promise<string> {
  const res = await executor.query<{ balance: string }>(
    `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS balance
     FROM public.ledger_entries
     WHERE business_id = $1
       AND customer_id = $2`,
    [businessId, customerId],
  );
  return res.rows[0]?.balance ?? '0.00';
}

async function loadExistingTransactionResult(
  executor: DbQueryable,
  businessId: string,
  tx: TransactionRecord,
): Promise<TransactionWriteResult> {
  const ledgerRes = await executor.query<LedgerEntry>(
    `SELECT
       id,
       business_id,
       customer_id,
       transaction_id,
       payment_id,
       entry_type,
       amount::numeric(14,2)::text AS amount,
       created_at::text AS created_at
     FROM public.ledger_entries
     WHERE business_id = $1
       AND transaction_id = $2
     LIMIT 1`,
    [businessId, tx.id],
  );

  const balance = tx.customer_id
    ? await computeCustomerBalance(executor, businessId, tx.customer_id)
    : null;

  return {
    transaction: tx,
    ledgerEntry: ledgerRes.rows[0] ?? null,
    balance,
    deduplicated: true,
  };
}

export function createLedgerService(deps: LedgerServiceDeps) {
  const { pool } = deps;
  const maxAmountInr = deps.maxTransactionAmountInr ?? 1_000_000;
  const maxAmountPaise = BigInt(maxAmountInr) * 100n;
  const nowFn = deps.now ?? (() => new Date());

  function parseAndValidatePaise(
    rawAmount: string | number,
    options: { allowNegative: boolean },
  ): bigint {
    const paise = parseDecimalToPaise(rawAmount, options);
    if (paise === null || paise === 0n) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Amount must be a non-zero decimal with at most 2 decimal places',
      );
    }

    const absPaise = paise < 0n ? -paise : paise;
    if (!options.allowNegative && paise <= 0n) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Amount must be greater than 0');
    }
    if (absPaise > maxAmountPaise) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Amount exceeds maximum single transaction limit of ₹${maxAmountInr}`,
      );
    }

    return paise;
  }

  async function recordStandardTransaction(
    ctx: KhataActorContext,
    params: {
      customerId: string | null;
      transactionType: 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';
      txAmountPaise: bigint;
      ledgerDeltaPaise: bigint | null;
      description?: string;
      idempotencyKey: string;
      auditAction?: string;
      paymentId?: string | null;
      client?: PoolClient;
    },
  ): Promise<TransactionWriteResult> {
    const ownClient = !params.client;
    const client = params.client ?? (await pool.connect());

    try {
      if (ownClient) {
        await client.query('BEGIN');
      }

      const existingRes = await client.query<TransactionRecord>(
        `SELECT
           id,
           business_id,
           customer_id,
           transaction_type,
           amount::numeric(14,2)::text AS amount,
           description,
           idempotency_key,
           created_by,
           created_at::text AS created_at,
           reverses_transaction_id
         FROM public.transactions
         WHERE business_id = $1
           AND idempotency_key = $2
         LIMIT 1`,
        [ctx.businessId, params.idempotencyKey],
      );

      if (existingRes.rows[0]) {
        const existingResult = await loadExistingTransactionResult(
          client,
          ctx.businessId,
          existingRes.rows[0],
        );
        if (ownClient) {
          await client.query('COMMIT');
        }
        return existingResult;
      }

      if (params.customerId) {
        const customerRes = await client.query<{ id: string; archived_at: string | null }>(
          `SELECT id, archived_at::text AS archived_at
           FROM public.customers
           WHERE business_id = $1
             AND id = $2
           FOR UPDATE`,
          [ctx.businessId, params.customerId],
        );
        const customer = customerRes.rows[0];
        if (!customer) {
          throw new AppError(404, 'NOT_FOUND', 'Customer not found in this business');
        }
        if (customer.archived_at !== null) {
          throw new AppError(409, 'CONFLICT', 'Cannot record transaction for an archived customer');
        }
      }

      const txInsert = await client.query<TransactionRecord>(
        `INSERT INTO public.transactions (
           business_id,
           customer_id,
           transaction_type,
           amount,
           description,
           idempotency_key,
           created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (business_id, idempotency_key) DO NOTHING
         RETURNING
           id,
           business_id,
           customer_id,
           transaction_type,
           amount::numeric(14,2)::text AS amount,
           description,
           idempotency_key,
           created_by,
           created_at::text AS created_at,
           reverses_transaction_id`,
        [
          ctx.businessId,
          params.customerId,
          params.transactionType,
          formatPaiseToDecimal(params.txAmountPaise),
          params.description ?? null,
          params.idempotencyKey,
          ctx.actorId,
        ],
      );

      const insertedTx = txInsert.rows[0];
      if (!insertedTx) {
        // Concurrent request with the same idempotency_key won the race.
        const racedRes = await client.query<TransactionRecord>(
          `SELECT
             id,
             business_id,
             customer_id,
             transaction_type,
             amount::numeric(14,2)::text AS amount,
             description,
             idempotency_key,
             created_by,
             created_at::text AS created_at,
             reverses_transaction_id
           FROM public.transactions
           WHERE business_id = $1
             AND idempotency_key = $2
           LIMIT 1`,
          [ctx.businessId, params.idempotencyKey],
        );
        const raced = racedRes.rows[0];
        if (!raced) {
          throw new Error('Idempotent transaction lookup failed after conflict');
        }
        const existingResult = await loadExistingTransactionResult(client, ctx.businessId, raced);
        if (ownClient) {
          await client.query('COMMIT');
        }
        return existingResult;
      }

      let ledgerEntry: LedgerEntry | null = null;
      if (params.ledgerDeltaPaise !== null && params.customerId !== null) {
        const ledgerInsert = await client.query<LedgerEntry>(
          `INSERT INTO public.ledger_entries (
             business_id,
             customer_id,
             transaction_id,
             payment_id,
             entry_type,
             amount
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING
             id,
             business_id,
             customer_id,
             transaction_id,
             payment_id,
             entry_type,
             amount::numeric(14,2)::text AS amount,
             created_at::text AS created_at`,
          [
            ctx.businessId,
            params.customerId,
            insertedTx.id,
            params.paymentId ?? null,
            params.transactionType,
            formatPaiseToDecimal(params.ledgerDeltaPaise),
          ],
        );
        ledgerEntry = ledgerInsert.rows[0] ?? null;
      }

      if (params.transactionType === 'PAYMENT' && params.customerId !== null) {
        await client.query(
          `UPDATE public.reminders
           SET status = 'cancelled',
               cancelled_reason = 'payment_received'
           WHERE business_id = $1
             AND customer_id = $2
             AND status IN ('pending', 'approved')`,
          [ctx.businessId, params.customerId],
        );
      }

      if (params.auditAction) {
        await writeAuditLog(client, {
          businessId: ctx.businessId,
          actorId: ctx.actorId,
          action: params.auditAction,
          resourceType: 'transaction',
          resourceId: insertedTx.id,
          metadata: {
            customerId: params.customerId,
            transactionType: params.transactionType,
            amount: insertedTx.amount,
            ledgerDelta: ledgerEntry?.amount ?? null,
            description: params.description ?? null,
          },
        });
      }

      const balance = params.customerId
        ? await computeCustomerBalance(client, ctx.businessId, params.customerId)
        : null;

      if (ownClient) {
        await client.query('COMMIT');
      }

      return {
        transaction: insertedTx,
        ledgerEntry,
        balance,
        deduplicated: false,
      };
    } catch (error) {
      if (ownClient) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
      }
      throw error;
    } finally {
      if (ownClient) {
        client.release();
      }
    }
  }

  return {
    async addCredit(
      ctx: KhataActorContext,
      input: {
        customerId: string;
        amount: string | number;
        description?: string;
        idempotencyKey: string;
      },
    ): Promise<TransactionWriteResult> {
      const paise = parseAndValidatePaise(input.amount, { allowNegative: false });
      return recordStandardTransaction(ctx, {
        customerId: input.customerId,
        transactionType: 'CREDIT',
        txAmountPaise: paise,
        ledgerDeltaPaise: paise, // CREDIT increases positive outstanding balance (+amount)
        description: input.description,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async recordPayment(
      ctx: KhataActorContext,
      input: {
        customerId: string;
        amount: string | number;
        description?: string;
        idempotencyKey: string;
        paymentId?: string | null;
        client?: PoolClient;
      },
    ): Promise<TransactionWriteResult> {
      const paise = parseAndValidatePaise(input.amount, { allowNegative: false });
      return recordStandardTransaction(ctx, {
        customerId: input.customerId,
        transactionType: 'PAYMENT',
        txAmountPaise: paise,
        ledgerDeltaPaise: -paise, // PAYMENT reduces outstanding balance (-amount)
        description: input.description,
        idempotencyKey: input.idempotencyKey,
        paymentId: input.paymentId,
        client: input.client,
      });
    },

    /**
     * SALE semantics:
     * - A cash SALE creates NO ledger_entries row (zero ledger delta) and is counted in sales totals.
     * - A sale on credit must be recorded via addCredit() as transaction_type = 'CREDIT'.
     */
    async recordSale(
      ctx: KhataActorContext,
      input: {
        customerId?: string;
        amount: string | number;
        description?: string;
        idempotencyKey: string;
      },
    ): Promise<TransactionWriteResult> {
      const paise = parseAndValidatePaise(input.amount, { allowNegative: false });
      return recordStandardTransaction(ctx, {
        customerId: input.customerId ?? null,
        transactionType: 'SALE',
        txAmountPaise: paise,
        ledgerDeltaPaise: null,
        description: input.description,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async adjust(
      ctx: KhataActorContext,
      input: {
        customerId: string;
        amount: string | number;
        reason: string;
        idempotencyKey: string;
        client?: PoolClient;
      },
    ): Promise<TransactionWriteResult> {
      if (ctx.role !== 'owner' && ctx.role !== 'manager') {
        throw new AppError(403, 'FORBIDDEN', 'Only owner or manager can create ledger adjustments');
      }

      const reason = input.reason.trim();
      if (!reason) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Reason is required for ADJUSTMENT');
      }

      const signedPaise = parseAndValidatePaise(input.amount, { allowNegative: true });
      const magnitudePaise = signedPaise < 0n ? -signedPaise : signedPaise;

      return recordStandardTransaction(ctx, {
        customerId: input.customerId,
        transactionType: 'ADJUSTMENT',
        txAmountPaise: magnitudePaise,
        ledgerDeltaPaise: signedPaise,
        description: reason,
        idempotencyKey: input.idempotencyKey,
        auditAction: 'ledger.adjusted',
        client: input.client,
      });
    },

    async reverse(
      ctx: KhataActorContext,
      input: {
        transactionId: string;
        idempotencyKey: string;
        reason?: string;
        client?: PoolClient;
      },
    ): Promise<TransactionWriteResult> {
      if (ctx.role !== 'owner' && ctx.role !== 'manager') {
        throw new AppError(403, 'FORBIDDEN', 'Only owner or manager can reverse transactions');
      }

      const ownsTransaction = !input.client;
      const client = input.client ?? (await pool.connect());

      try {
        if (ownsTransaction) {
          await client.query('BEGIN');
        }

        const existingIdempotent = await client.query<TransactionRecord>(
          `SELECT
             id,
             business_id,
             customer_id,
             transaction_type,
             amount::numeric(14,2)::text AS amount,
             description,
             idempotency_key,
             created_by,
             created_at::text AS created_at,
             reverses_transaction_id
           FROM public.transactions
           WHERE business_id = $1
             AND idempotency_key = $2
           LIMIT 1`,
          [ctx.businessId, input.idempotencyKey],
        );

        if (existingIdempotent.rows[0]) {
          const existingResult = await loadExistingTransactionResult(
            client,
            ctx.businessId,
            existingIdempotent.rows[0],
          );
          if (ownsTransaction) {
            await client.query('COMMIT');
          }
          return existingResult;
        }

        const targetRes = await client.query<TransactionRecord>(
          `SELECT
             id,
             business_id,
             customer_id,
             transaction_type,
             amount::numeric(14,2)::text AS amount,
             description,
             idempotency_key,
             created_by,
             created_at::text AS created_at,
             reverses_transaction_id
           FROM public.transactions
           WHERE business_id = $1
             AND id = $2
           FOR UPDATE`,
          [ctx.businessId, input.transactionId],
        );

        const target = targetRes.rows[0];
        if (!target) {
          throw new AppError(404, 'NOT_FOUND', 'Transaction not found in this business');
        }

        if (target.transaction_type === 'REVERSAL') {
          throw new AppError(400, 'VALIDATION_ERROR', 'Cannot reverse a REVERSAL transaction');
        }

        const alreadyReversed = await client.query<{ id: string }>(
          `SELECT id
           FROM public.transactions
           WHERE business_id = $1
             AND reverses_transaction_id = $2
           LIMIT 1`,
          [ctx.businessId, target.id],
        );
        if (alreadyReversed.rows[0]) {
          throw new AppError(409, 'CONFLICT', 'Transaction has already been reversed');
        }

        if (target.customer_id) {
          await client.query(
            `SELECT id
             FROM public.customers
             WHERE business_id = $1
               AND id = $2
             FOR UPDATE`,
            [ctx.businessId, target.customer_id],
          );
        }

        const reversalDescription = input.reason?.trim() || `Reversal of ${target.id}`;
        const reversalInsert = await client.query<TransactionRecord>(
          `INSERT INTO public.transactions (
             business_id,
             customer_id,
             transaction_type,
             amount,
             description,
             idempotency_key,
             created_by,
             reverses_transaction_id
           )
           VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7)
           RETURNING
             id,
             business_id,
             customer_id,
             transaction_type,
             amount::numeric(14,2)::text AS amount,
             description,
             idempotency_key,
             created_by,
             created_at::text AS created_at,
             reverses_transaction_id`,
          [
            ctx.businessId,
            target.customer_id,
            target.amount,
            reversalDescription,
            input.idempotencyKey,
            ctx.actorId,
            target.id,
          ],
        );

        const reversalTx = reversalInsert.rows[0];
        if (!reversalTx) {
          throw new Error('Failed to create reversal transaction');
        }

        const targetLedgerRes = await client.query<{ amount: string }>(
          `SELECT amount::numeric(14,2)::text AS amount
           FROM public.ledger_entries
           WHERE business_id = $1
             AND transaction_id = $2
           LIMIT 1`,
          [ctx.businessId, target.id],
        );

        let reversalLedger: LedgerEntry | null = null;
        const targetLedgerRow = targetLedgerRes.rows[0];
        if (targetLedgerRow && target.customer_id) {
          const origDeltaPaise = parseDecimalToPaise(targetLedgerRow.amount, {
            allowNegative: true,
          });
          if (origDeltaPaise === null) {
            throw new Error('Invalid target ledger entry amount');
          }

          const ledgerInsert = await client.query<LedgerEntry>(
            `INSERT INTO public.ledger_entries (
               business_id,
               customer_id,
               transaction_id,
               entry_type,
               amount
             )
             VALUES ($1, $2, $3, 'REVERSAL', $4)
             RETURNING
               id,
               business_id,
               customer_id,
               transaction_id,
               payment_id,
               entry_type,
               amount::numeric(14,2)::text AS amount,
               created_at::text AS created_at`,
            [
              ctx.businessId,
              target.customer_id,
              reversalTx.id,
              formatPaiseToDecimal(-origDeltaPaise),
            ],
          );
          reversalLedger = ledgerInsert.rows[0] ?? null;
        }

        await writeAuditLog(client, {
          businessId: ctx.businessId,
          actorId: ctx.actorId,
          action: 'transaction.reversed',
          resourceType: 'transaction',
          resourceId: reversalTx.id,
          metadata: {
            reversedTransactionId: target.id,
            originalType: target.transaction_type,
            amount: target.amount,
            reason: input.reason?.trim() ?? null,
          },
        });

        const balance = target.customer_id
          ? await computeCustomerBalance(client, ctx.businessId, target.customer_id)
          : null;

        if (ownsTransaction) {
          await client.query('COMMIT');
        }

        return {
          transaction: reversalTx,
          ledgerEntry: reversalLedger,
          balance,
          deduplicated: false,
        };
      } catch (error) {
        if (ownsTransaction) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // ignore rollback error
          }
        }
        if (isPgUniqueViolation(error)) {
          throw new AppError(409, 'CONFLICT', 'Transaction has already been reversed');
        }
        throw error;
      } finally {
        if (ownsTransaction) {
          client.release();
        }
      }
    },

    async listTransactions(
      businessId: string,
      filters: {
        customerId?: string;
        type?: TransactionType;
        from?: string;
        to?: string;
      } = {},
    ): Promise<TransactionRecord[]> {
      const result = await this.listTransactionsPaginated(businessId, filters);
      return result.transactions;
    },

    async listTransactionsPaginated(
      businessId: string,
      filters: {
        customerId?: string;
        type?: TransactionType;
        from?: string;
        to?: string;
        limit?: number;
        offset?: number;
      } = {},
    ): Promise<{
      transactions: TransactionRecord[];
      total: number;
      limit: number;
      offset: number;
    }> {
      const fromUtc = filters.from ? getIstDayRangeUtc(filters.from).startUtc : null;
      const toUtc = filters.to ? getIstDayRangeUtc(filters.to).endUtc : null;
      const offset = filters.offset ?? 0;
      const limit = filters.limit ?? null;

      const [countRes, rowsRes] = await Promise.all([
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.transactions t
           WHERE t.business_id = $1
             AND ($2::uuid IS NULL OR t.customer_id = $2)
             AND ($3::public.transaction_type IS NULL OR t.transaction_type = $3)
             AND ($4::timestamptz IS NULL OR t.created_at >= $4)
             AND ($5::timestamptz IS NULL OR t.created_at < $5)`,
          [businessId, filters.customerId ?? null, filters.type ?? null, fromUtc, toUtc],
        ),
        pool.query<TransactionRecord>(
          `SELECT
             t.id,
             t.business_id,
             t.customer_id,
             t.transaction_type,
             t.amount::numeric(14,2)::text AS amount,
             t.description,
             t.idempotency_key,
             t.created_by,
             t.created_at::text AS created_at,
             t.reverses_transaction_id,
             c.name AS customer_name,
             EXISTS (
               SELECT 1
               FROM public.transactions rev
               WHERE rev.business_id = t.business_id
                 AND rev.reverses_transaction_id = t.id
             ) AS is_reversed
           FROM public.transactions t
           LEFT JOIN public.customers c
             ON c.business_id = t.business_id
            AND c.id = t.customer_id
           WHERE t.business_id = $1
             AND ($2::uuid IS NULL OR t.customer_id = $2)
             AND ($3::public.transaction_type IS NULL OR t.transaction_type = $3)
             AND ($4::timestamptz IS NULL OR t.created_at >= $4)
             AND ($5::timestamptz IS NULL OR t.created_at < $5)
           ORDER BY t.created_at DESC, t.id DESC
           LIMIT $6
           OFFSET $7`,
          [
            businessId,
            filters.customerId ?? null,
            filters.type ?? null,
            fromUtc,
            toUtc,
            limit,
            offset,
          ],
        ),
      ]);

      const total = Number(countRes.rows[0]?.total ?? '0');
      return {
        transactions: rowsRes.rows,
        total,
        limit: limit ?? (total > 0 ? total : 20),
        offset,
      };
    },

    async getBalance(
      businessId: string,
      customerId: string,
    ): Promise<{ customer_id: string; balance: string }> {
      const customerCheck = await pool.query<{ id: string }>(
        `SELECT id FROM public.customers WHERE business_id = $1 AND id = $2 LIMIT 1`,
        [businessId, customerId],
      );
      if (!customerCheck.rows[0]) {
        throw new AppError(404, 'NOT_FOUND', 'Customer not found in this business');
      }

      const balance = await computeCustomerBalance(pool, businessId, customerId);
      return {
        customer_id: customerId,
        balance,
      };
    },

    async getStatement(
      businessId: string,
      customerId: string,
      range: { from?: string; to?: string } = {},
    ): Promise<CustomerStatementResult> {
      const customerCheck = await pool.query<{ id: string }>(
        `SELECT id FROM public.customers WHERE business_id = $1 AND id = $2 LIMIT 1`,
        [businessId, customerId],
      );
      if (!customerCheck.rows[0]) {
        throw new AppError(404, 'NOT_FOUND', 'Customer not found in this business');
      }

      const fromUtc = range.from ? getIstDayRangeUtc(range.from).startUtc : null;
      const toUtc = range.to ? getIstDayRangeUtc(range.to).endUtc : null;

      const [openingRes, closingRes, currentBalance, entriesRes] = await Promise.all([
        fromUtc
          ? pool.query<{ balance: string }>(
              `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS balance
               FROM public.ledger_entries
               WHERE business_id = $1
                 AND customer_id = $2
                 AND created_at < $3`,
              [businessId, customerId, fromUtc],
            )
          : Promise.resolve({ rows: [{ balance: '0.00' }] }),
        toUtc
          ? pool.query<{ balance: string }>(
              `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS balance
               FROM public.ledger_entries
               WHERE business_id = $1
                 AND customer_id = $2
                 AND created_at < $3`,
              [businessId, customerId, toUtc],
            )
          : Promise.resolve(null),
        computeCustomerBalance(pool, businessId, customerId),
        pool.query<StatementEntry>(
          `SELECT
             le.id,
             le.transaction_id,
             le.entry_type,
             le.amount::numeric(14,2)::text AS amount,
             t.description,
             le.created_at::text AS created_at
           FROM public.ledger_entries le
           INNER JOIN public.transactions t
             ON t.business_id = le.business_id
            AND t.id = le.transaction_id
           WHERE le.business_id = $1
             AND le.customer_id = $2
             AND ($3::timestamptz IS NULL OR le.created_at >= $3)
             AND ($4::timestamptz IS NULL OR le.created_at < $4)
           ORDER BY le.created_at ASC, le.id ASC`,
          [businessId, customerId, fromUtc, toUtc],
        ),
      ]);

      return {
        customer_id: customerId,
        from: range.from ?? null,
        to: range.to ?? null,
        timezone: 'Asia/Kolkata',
        opening_balance: openingRes.rows[0]?.balance ?? '0.00',
        closing_balance: closingRes ? (closingRes.rows[0]?.balance ?? '0.00') : currentBalance,
        current_balance: currentBalance,
        entries: entriesRes.rows,
      };
    },

    async getDailySummary(businessId: string, dateStr?: string): Promise<DailySummary> {
      const targetDate = dateStr ?? getIstDateString(nowFn());
      const { startUtc, endUtc } = getIstDayRangeUtc(targetDate);

      const [dayRes, outstandingRes] = await Promise.all([
        pool.query<{
          total_sales: string;
          credit_added: string;
          payments_collected: string;
          transaction_count: string;
        }>(
          `SELECT
             (
               COALESCE(SUM(CASE WHEN t.transaction_type = 'SALE' THEN t.amount ELSE 0 END), 0)
               - COALESCE(
                   SUM(
                     CASE
                       WHEN t.transaction_type = 'REVERSAL' AND orig.transaction_type = 'SALE'
                       THEN t.amount
                       ELSE 0
                     END
                   ),
                   0
                 )
             )::numeric(14,2)::text AS total_sales,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'CREDIT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS credit_added,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'PAYMENT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS payments_collected,
             COUNT(t.id)::text AS transaction_count
           FROM public.transactions t
           LEFT JOIN public.transactions orig
             ON orig.business_id = t.business_id
            AND orig.id = t.reverses_transaction_id
           WHERE t.business_id = $1
             AND t.created_at >= $2
             AND t.created_at < $3`,
          [businessId, startUtc, endUtc],
        ),
        pool.query<{ total_outstanding: string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS total_outstanding
           FROM public.ledger_entries
           WHERE business_id = $1`,
          [businessId],
        ),
      ]);

      const dayRow = dayRes.rows[0];
      return {
        date: targetDate,
        timezone: 'Asia/Kolkata',
        total_sales: dayRow?.total_sales ?? '0.00',
        credit_added: dayRow?.credit_added ?? '0.00',
        payments_collected: dayRow?.payments_collected ?? '0.00',
        total_outstanding: outstandingRes.rows[0]?.total_outstanding ?? '0.00',
        transaction_count: Number(dayRow?.transaction_count ?? '0'),
      };
    },

    async getBusinessSummary(businessId: string): Promise<{
      total_outstanding: string;
      customer_count: number;
      today: DailySummary;
    }> {
      const [outstandingRes, countRes, today] = await Promise.all([
        pool.query<{ total_outstanding: string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS total_outstanding
           FROM public.ledger_entries
           WHERE business_id = $1`,
          [businessId],
        ),
        pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM public.customers
           WHERE business_id = $1
             AND archived_at IS NULL`,
          [businessId],
        ),
        this.getDailySummary(businessId),
      ]);

      return {
        total_outstanding: outstandingRes.rows[0]?.total_outstanding ?? '0.00',
        customer_count: Number(countRes.rows[0]?.count ?? '0'),
        today,
      };
    },

    async getMonthlySummary(businessId: string, monthStr?: string): Promise<MonthlyReport> {
      const targetMonth = monthStr ?? getIstMonthString(nowFn());
      const { startUtc, endUtc, dates } = getIstMonthRangeUtc(targetMonth);

      const [daysRes, adjRes, outstandingRes] = await Promise.all([
        pool.query<{
          ist_date: string;
          total_sales: string;
          credit_added: string;
          payments_collected: string;
          transaction_count: string;
        }>(
          `SELECT
             (t.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS ist_date,
             (
               COALESCE(SUM(CASE WHEN t.transaction_type = 'SALE' THEN t.amount ELSE 0 END), 0)
               - COALESCE(
                   SUM(
                     CASE
                       WHEN t.transaction_type = 'REVERSAL' AND orig.transaction_type = 'SALE'
                       THEN t.amount
                       ELSE 0
                     END
                   ),
                   0
                 )
             )::numeric(14,2)::text AS total_sales,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'CREDIT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS credit_added,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'PAYMENT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS payments_collected,
             COUNT(t.id)::text AS transaction_count
           FROM public.transactions t
           LEFT JOIN public.transactions orig
             ON orig.business_id = t.business_id
            AND orig.id = t.reverses_transaction_id
           WHERE t.business_id = $1
             AND t.created_at >= $2
             AND t.created_at < $3
           GROUP BY ist_date
           ORDER BY ist_date ASC`,
          [businessId, startUtc, endUtc],
        ),
        pool.query<{ net_adjustments: string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS net_adjustments
           FROM public.ledger_entries
           WHERE business_id = $1
             AND entry_type = 'ADJUSTMENT'
             AND created_at >= $2
             AND created_at < $3`,
          [businessId, startUtc, endUtc],
        ),
        pool.query<{ total_outstanding: string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS total_outstanding
           FROM public.ledger_entries
           WHERE business_id = $1`,
          [businessId],
        ),
      ]);

      const byDate = new Map(daysRes.rows.map((row) => [row.ist_date, row]));
      let salesPaise = 0n;
      let creditPaise = 0n;
      let paymentsPaise = 0n;
      let txCount = 0;

      const days: MonthlyDayBreakdown[] = dates.map((date) => {
        const found = byDate.get(date);
        if (!found) {
          return {
            date,
            total_sales: '0.00',
            credit_added: '0.00',
            payments_collected: '0.00',
            transaction_count: 0,
          };
        }
        salesPaise += parseDecimalToPaise(found.total_sales, { allowNegative: true }) ?? 0n;
        creditPaise += parseDecimalToPaise(found.credit_added) ?? 0n;
        paymentsPaise += parseDecimalToPaise(found.payments_collected) ?? 0n;
        const count = Number(found.transaction_count);
        txCount += count;
        return {
          date,
          total_sales: found.total_sales,
          credit_added: found.credit_added,
          payments_collected: found.payments_collected,
          transaction_count: count,
        };
      });

      return {
        month: targetMonth,
        timezone: 'Asia/Kolkata',
        total_sales: formatPaiseToDecimal(salesPaise),
        credit_added: formatPaiseToDecimal(creditPaise),
        payments_collected: formatPaiseToDecimal(paymentsPaise),
        net_adjustments: adjRes.rows[0]?.net_adjustments ?? '0.00',
        total_outstanding: outstandingRes.rows[0]?.total_outstanding ?? '0.00',
        transaction_count: txCount,
        days,
      };
    },

    async getTrend(businessId: string, granularity: TrendGranularity): Promise<TrendReport> {
      const monthNames = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ];

      if (granularity === 'monthly') {
        const months = getRecentIstMonths(6, nowFn());
        const startUtc = getIstMonthRangeUtc(months[0]!).startUtc;
        const endUtc = getIstMonthRangeUtc(months[months.length - 1]!).endUtc;

        const res = await pool.query<{
          period: string;
          total_sales: string;
          credit_added: string;
          payments_collected: string;
        }>(
          `SELECT
             to_char(t.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS period,
             (
               COALESCE(SUM(CASE WHEN t.transaction_type = 'SALE' THEN t.amount ELSE 0 END), 0)
               - COALESCE(
                   SUM(
                     CASE
                       WHEN t.transaction_type = 'REVERSAL' AND orig.transaction_type = 'SALE'
                       THEN t.amount
                       ELSE 0
                     END
                   ),
                   0
                 )
             )::numeric(14,2)::text AS total_sales,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'CREDIT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS credit_added,
             COALESCE(
               SUM(CASE WHEN t.transaction_type = 'PAYMENT' THEN t.amount ELSE 0 END),
               0
             )::numeric(14,2)::text AS payments_collected
           FROM public.transactions t
           LEFT JOIN public.transactions orig
             ON orig.business_id = t.business_id
            AND orig.id = t.reverses_transaction_id
           WHERE t.business_id = $1
             AND t.created_at >= $2
             AND t.created_at < $3
           GROUP BY period
           ORDER BY period ASC`,
          [businessId, startUtc, endUtc],
        );

        const byMonth = new Map(res.rows.map((r) => [r.period, r]));
        const points: TrendPoint[] = months.map((period) => {
          const [yyyy, mm] = period.split('-');
          const mLabel = monthNames[Number(mm) - 1] ?? mm;
          const found = byMonth.get(period);
          return {
            period,
            label: `${mLabel} ${yyyy!.slice(2)}`,
            total_sales: found?.total_sales ?? '0.00',
            credit_added: found?.credit_added ?? '0.00',
            payments_collected: found?.payments_collected ?? '0.00',
          };
        });

        return {
          granularity,
          timezone: 'Asia/Kolkata',
          points,
        };
      }

      const dates = getRecentIstDates(14, nowFn());
      const startUtc = getIstDayRangeUtc(dates[0]!).startUtc;
      const endUtc = getIstDayRangeUtc(dates[dates.length - 1]!).endUtc;

      const res = await pool.query<{
        period: string;
        total_sales: string;
        credit_added: string;
        payments_collected: string;
      }>(
        `SELECT
           (t.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS period,
           (
             COALESCE(SUM(CASE WHEN t.transaction_type = 'SALE' THEN t.amount ELSE 0 END), 0)
             - COALESCE(
                 SUM(
                   CASE
                     WHEN t.transaction_type = 'REVERSAL' AND orig.transaction_type = 'SALE'
                     THEN t.amount
                     ELSE 0
                   END
                 ),
                 0
               )
           )::numeric(14,2)::text AS total_sales,
           COALESCE(
             SUM(CASE WHEN t.transaction_type = 'CREDIT' THEN t.amount ELSE 0 END),
             0
           )::numeric(14,2)::text AS credit_added,
           COALESCE(
             SUM(CASE WHEN t.transaction_type = 'PAYMENT' THEN t.amount ELSE 0 END),
             0
           )::numeric(14,2)::text AS payments_collected
         FROM public.transactions t
         LEFT JOIN public.transactions orig
           ON orig.business_id = t.business_id
          AND orig.id = t.reverses_transaction_id
         WHERE t.business_id = $1
           AND t.created_at >= $2
           AND t.created_at < $3
         GROUP BY period
         ORDER BY period ASC`,
        [businessId, startUtc, endUtc],
      );

      const byDate = new Map(res.rows.map((r) => [r.period, r]));
      const points: TrendPoint[] = dates.map((period) => {
        const [, mm, dd] = period.split('-');
        const mLabel = monthNames[Number(mm) - 1] ?? mm;
        const found = byDate.get(period);
        return {
          period,
          label: `${Number(dd)} ${mLabel}`,
          total_sales: found?.total_sales ?? '0.00',
          credit_added: found?.credit_added ?? '0.00',
          payments_collected: found?.payments_collected ?? '0.00',
        };
      });

      return {
        granularity: 'daily',
        timezone: 'Asia/Kolkata',
        points,
      };
    },

    async getOutstandingReport(businessId: string): Promise<OutstandingReport> {
      const [customersRes, totalRes] = await Promise.all([
        pool.query<CustomerWithBalance>(
          `SELECT
             c.id,
             c.business_id,
             c.name,
             c.name_normalized,
             c.phone,
             c.archived_at::text AS archived_at,
             c.created_at::text AS created_at,
             COALESCE(cb.balance, 0)::numeric(14,2)::text AS balance
           FROM public.customers c
           LEFT JOIN public.customer_balances cb
             ON cb.business_id = c.business_id
            AND cb.customer_id = c.id
           WHERE c.business_id = $1
             AND c.archived_at IS NULL
             AND COALESCE(cb.balance, 0) <> 0
           ORDER BY COALESCE(cb.balance, 0) DESC, c.name ASC`,
          [businessId],
        ),
        pool.query<{ total_outstanding: string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS total_outstanding
           FROM public.ledger_entries
           WHERE business_id = $1`,
          [businessId],
        ),
      ]);

      let advancePaise = 0n;
      for (const row of customersRes.rows) {
        const balPaise = parseDecimalToPaise(row.balance, { allowNegative: true }) ?? 0n;
        if (balPaise < 0n) {
          advancePaise += -balPaise;
        }
      }

      return {
        total_outstanding: totalRes.rows[0]?.total_outstanding ?? '0.00',
        total_advance: formatPaiseToDecimal(advancePaise),
        customers: customersRes.rows,
      };
    },
  };
}
