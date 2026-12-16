import {
  CreateCustomerBodySchema,
  UpdateCustomerBodySchema,
  type BusinessRole,
  type CreateCustomerBody,
  type CustomerFilter,
  type CustomerWithBalance,
  type UpdateCustomerBody,
} from '@hisabai/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike, type DbQueryable } from '../../services/auditLog.js';
import { customerSearchAnchors, normalizeCustomerName, scoreCustomerMatch } from './normalize.js';

export interface KhataActorContext {
  businessId: string;
  actorId: string;
  role: BusinessRole;
}

interface CustomerRow {
  id: string;
  business_id: string;
  name: string;
  name_normalized: string;
  phone: string | null;
  archived_at: string | null;
  created_at: string;
  balance: string;
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

async function computeCustomerBalanceTx(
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

export function createCustomerService(pool: DbPoolLike) {
  return {
    async create(
      ctx: KhataActorContext,
      rawInput: CreateCustomerBody,
      whatsappCreationKey?: string,
    ): Promise<CustomerWithBalance> {
      const input = CreateCustomerBodySchema.parse(rawInput);
      const nameNormalized = normalizeCustomerName(input.name);
      if (!nameNormalized) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Customer name must contain valid characters');
      }

      try {
        const res = await pool.query<Omit<CustomerRow, 'balance'>>(
          `INSERT INTO public.customers (business_id, name, name_normalized, phone, whatsapp_creation_key)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (business_id, whatsapp_creation_key) DO UPDATE
           SET whatsapp_creation_key = EXCLUDED.whatsapp_creation_key
           RETURNING
             id,
             business_id,
             name,
             name_normalized,
             phone,
             archived_at::text AS archived_at,
             created_at::text AS created_at`,
          [
            ctx.businessId,
            input.name,
            nameNormalized,
            input.phone ?? null,
            whatsappCreationKey ?? null,
          ],
        );

        const row = res.rows[0];
        if (!row) {
          throw new Error('Failed to insert customer');
        }

        return {
          ...row,
          balance: '0.00',
        };
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new AppError(
            409,
            'CONFLICT',
            'A customer with this phone number already exists in this business',
          );
        }
        throw error;
      }
    },

    async search(
      businessId: string,
      options: { q?: string; includeArchived?: boolean } = {},
    ): Promise<CustomerWithBalance[]> {
      return (await this.searchPaginated(businessId, options)).customers;
    },

    async searchPaginated(
      businessId: string,
      options: {
        q?: string;
        includeArchived?: boolean;
        filter?: CustomerFilter;
        limit?: number;
        offset?: number;
      } = {},
    ): Promise<{
      customers: CustomerWithBalance[];
      total: number;
      limit: number;
      offset: number;
    }> {
      const rawQuery = options.q?.trim() ?? '';
      const filter = options.filter ?? 'all';
      const offset = options.offset ?? 0;

      const balanceClause =
        filter === 'due'
          ? 'AND COALESCE(cb.balance, 0) > 0'
          : filter === 'advance'
            ? 'AND COALESCE(cb.balance, 0) < 0'
            : filter === 'settled'
              ? 'AND COALESCE(cb.balance, 0) = 0'
              : '';

      if (!rawQuery) {
        const includeArchived = options.includeArchived === true;
        const limit = options.limit ?? null;

        const [countRes, rowsRes] = await Promise.all([
          pool.query<{ total: string }>(
            `SELECT COUNT(*)::text AS total
             FROM public.customers c
             LEFT JOIN public.customer_balances cb
               ON cb.business_id = c.business_id
              AND cb.customer_id = c.id
             WHERE c.business_id = $1
               AND ($2::boolean OR c.archived_at IS NULL)
               ${balanceClause}`,
            [businessId, includeArchived],
          ),
          pool.query<CustomerRow>(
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
               AND ($2::boolean OR c.archived_at IS NULL)
               ${balanceClause}
             ORDER BY c.created_at ASC, c.id ASC
             LIMIT $3
             OFFSET $4`,
            [businessId, includeArchived, limit, offset],
          ),
        ]);

        const total = Number(countRes.rows[0]?.total ?? '0');
        return {
          customers: rowsRes.rows,
          total,
          limit: limit ?? (total > 0 ? total : 20),
          offset,
        };
      }

      const normalizedQuery = normalizeCustomerName(rawQuery);
      const digits = rawQuery.replace(/\D/g, '');
      const phoneQuery = digits.length >= 3 ? digits : null;
      const candidates = await pool.query<Pick<CustomerRow, 'id' | 'name_normalized' | 'phone'>>(
        `SELECT c.id, c.name_normalized, c.phone
         FROM public.customers c
         WHERE c.business_id = $1
           AND ($2::boolean OR c.archived_at IS NULL)
           AND (
             EXISTS (SELECT 1 FROM unnest($3::text[]) anchor WHERE strpos(c.name_normalized, anchor) > 0)
             OR strpos(c.phone, $4::text) > 0
           )
         ORDER BY c.created_at, c.id`,
        [
          businessId,
          options.includeArchived === true,
          customerSearchAnchors(normalizedQuery),
          phoneQuery,
        ],
      );

      const ranked = [];
      for (const candidate of candidates.rows) {
        const nameScore = normalizedQuery
          ? scoreCustomerMatch(candidate.name_normalized, normalizedQuery)
          : null;
        const score = nameScore ?? (phoneQuery && candidate.phone?.includes(phoneQuery) ? 2 : null);
        if (score !== null) ranked.push({ id: candidate.id, score });
      }
      ranked.sort((a, b) => a.score - b.score);
      let ids = ranked.map((row) => row.id);

      if (balanceClause && ids.length > 0) {
        const filtered = await pool.query<{ id: string }>(
          `SELECT matched.id
           FROM unnest($2::uuid[]) WITH ORDINALITY matched(id, position)
           CROSS JOIN LATERAL (
             SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS balance
             FROM public.ledger_entries WHERE business_id = $1 AND customer_id = matched.id
           ) cb
           WHERE TRUE ${balanceClause}
           ORDER BY matched.position`,
          [businessId, ids],
        );
        ids = filtered.rows.map((row) => row.id);
      }

      const total = ids.length;
      const limit = options.limit ?? (total || 20);
      const page = ids.slice(offset, offset + limit);
      if (page.length === 0) return { customers: [], total, limit, offset };

      const rows = await pool.query<CustomerRow>(
        `SELECT c.id, c.business_id, c.name, c.name_normalized, c.phone,
                c.archived_at::text AS archived_at, c.created_at::text AS created_at,
                cb.balance
         FROM unnest($2::uuid[]) WITH ORDINALITY matched(id, position)
         JOIN public.customers c ON c.business_id = $1 AND c.id = matched.id
         CROSS JOIN LATERAL (
           SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS balance
           FROM public.ledger_entries WHERE business_id = $1 AND customer_id = c.id
         ) cb
         ORDER BY matched.position`,
        [businessId, page],
      );
      return { customers: rows.rows, total, limit, offset };
    },

    async getById(businessId: string, customerId: string): Promise<CustomerWithBalance> {
      const res = await pool.query<CustomerRow>(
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
           AND c.id = $2
         LIMIT 1`,
        [businessId, customerId],
      );

      const row = res.rows[0];
      if (!row) {
        throw new AppError(404, 'NOT_FOUND', 'Customer not found');
      }

      return row;
    },

    async update(
      ctx: KhataActorContext,
      customerId: string,
      rawInput: UpdateCustomerBody,
    ): Promise<CustomerWithBalance> {
      const input = UpdateCustomerBodySchema.parse(rawInput);

      if (input.archived === true) {
        return this.archive(ctx, customerId, {
          confirmNonZeroBalance: input.confirm_non_zero_balance === true,
          name: input.name,
          phone: input.phone,
        });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const existingRes = await client.query<Omit<CustomerRow, 'balance'>>(
          `SELECT
             id,
             business_id,
             name,
             name_normalized,
             phone,
             archived_at::text AS archived_at,
             created_at::text AS created_at
           FROM public.customers
           WHERE business_id = $1
             AND id = $2
           FOR UPDATE`,
          [ctx.businessId, customerId],
        );

        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Customer not found');
        }

        const nextName = input.name ?? existing.name;
        const nextNormalized = normalizeCustomerName(nextName);
        if (!nextNormalized) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Customer name must contain valid characters',
          );
        }
        const nextPhone = input.phone !== undefined ? input.phone : existing.phone;
        const nextArchivedAt = input.archived === false ? null : existing.archived_at;

        const updatedRes = await client.query<Omit<CustomerRow, 'balance'>>(
          `UPDATE public.customers
           SET
             name = $1,
             name_normalized = $2,
             phone = $3,
             archived_at = $4
           WHERE business_id = $5
             AND id = $6
           RETURNING
             id,
             business_id,
             name,
             name_normalized,
             phone,
             archived_at::text AS archived_at,
             created_at::text AS created_at`,
          [nextName, nextNormalized, nextPhone, nextArchivedAt, ctx.businessId, customerId],
        );

        const balance = await computeCustomerBalanceTx(client, ctx.businessId, customerId);
        await client.query('COMMIT');

        return {
          ...updatedRes.rows[0]!,
          balance,
        };
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback failure
        }
        if (isPgUniqueViolation(error)) {
          throw new AppError(
            409,
            'CONFLICT',
            'A customer with this phone number already exists in this business',
          );
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async archive(
      ctx: KhataActorContext,
      customerId: string,
      options: {
        confirmNonZeroBalance?: boolean;
        name?: string;
        phone?: string | null;
      } = {},
    ): Promise<CustomerWithBalance> {
      const confirmNonZeroBalance = options.confirmNonZeroBalance === true;
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const existingRes = await client.query<Omit<CustomerRow, 'balance'>>(
          `SELECT
             id,
             business_id,
             name,
             name_normalized,
             phone,
             archived_at::text AS archived_at,
             created_at::text AS created_at
           FROM public.customers
           WHERE business_id = $1
             AND id = $2
           FOR UPDATE`,
          [ctx.businessId, customerId],
        );

        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Customer not found');
        }

        const balance = await computeCustomerBalanceTx(client, ctx.businessId, customerId);

        if (balance !== '0.00') {
          if (ctx.role !== 'owner') {
            throw new AppError(
              403,
              'FORBIDDEN',
              'Only an owner can archive a customer with a non-zero balance',
            );
          }
          if (!confirmNonZeroBalance) {
            throw new AppError(
              409,
              'CONFLICT',
              `Customer has a non-zero balance (${balance}); confirm_non_zero_balance=true is required`,
            );
          }
        }

        const nextName = options.name ?? existing.name;
        const nextNormalized = normalizeCustomerName(nextName);
        if (!nextNormalized) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Customer name must contain valid characters',
          );
        }
        const nextPhone = options.phone !== undefined ? options.phone : existing.phone;

        const updatedRes = await client.query<Omit<CustomerRow, 'balance'>>(
          `UPDATE public.customers
           SET
             name = $1,
             name_normalized = $2,
             phone = $3,
             archived_at = COALESCE(archived_at, now())
           WHERE business_id = $4
             AND id = $5
           RETURNING
             id,
             business_id,
             name,
             name_normalized,
             phone,
             archived_at::text AS archived_at,
             created_at::text AS created_at`,
          [nextName, nextNormalized, nextPhone, ctx.businessId, customerId],
        );

        await writeAuditLog(client, {
          businessId: ctx.businessId,
          actorId: ctx.actorId,
          action: 'customer.archived',
          resourceType: 'customer',
          resourceId: customerId,
          metadata: {
            balance,
            confirmNonZeroBalance,
          },
        });

        await client.query('COMMIT');

        return {
          ...updatedRes.rows[0]!,
          balance,
        };
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback failure
        }
        if (isPgUniqueViolation(error)) {
          throw new AppError(
            409,
            'CONFLICT',
            'A customer with this phone number already exists in this business',
          );
        }
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
