import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BusinessStatus,
  DbStatus,
  PlatformAdminProfile,
  SupportAccessGrant,
} from '@hisabai/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike } from '../../services/auditLog.js';
import type { createCustomerService } from '../khata/customerService.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import { getIstDayRangeUtc } from '../khata/normalize.js';

export interface AdminServiceDeps {
  pool: DbPoolLike;
  supabaseAdmin: SupabaseClient;
  customerService: ReturnType<typeof createCustomerService>;
  ledgerService: ReturnType<typeof createLedgerService>;
  checkDb: () => Promise<DbStatus>;
  now?: () => Date;
}

function estimateGeminiCostUsd(inputTokens: number, outputTokens: number): number {
  const cost = (inputTokens * 0.3 + outputTokens * 2.5) / 1_000_000;
  return Number(cost.toFixed(6));
}

export function createAdminService(deps: AdminServiceDeps) {
  const { pool, supabaseAdmin, customerService, ledgerService, checkDb } = deps;
  const nowFn = deps.now ?? (() => new Date());

  async function assertActiveGrantOrLogDenial(params: {
    admin: PlatformAdminProfile;
    actorUserId: string;
    businessId: string;
    endpoint: string;
  }): Promise<{ grant: SupportAccessGrant; businessName: string }> {
    const bizRes = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM public.businesses WHERE id = $1 LIMIT 1`,
      [params.businessId],
    );
    const business = bizRes.rows[0];
    if (!business) {
      throw new AppError(404, 'NOT_FOUND', 'Business not found');
    }

    const nowIso = nowFn().toISOString();
    const grantRes = await pool.query<SupportAccessGrant>(
      `SELECT
         id,
         admin_id,
         business_id,
         reason,
         granted_by,
         expires_at::text AS expires_at,
         created_at::text AS created_at
       FROM public.support_access_grants
       WHERE admin_id = $1
         AND business_id = $2
         AND expires_at > $3
       ORDER BY expires_at DESC
       LIMIT 1`,
      [params.admin.id, params.businessId, nowIso],
    );

    const grant = grantRes.rows[0];
    if (!grant) {
      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorUserId,
        action: 'admin.private_data_access_denied',
        resourceType: 'support_access_grant',
        resourceId: params.businessId,
        metadata: {
          adminId: params.admin.id,
          adminRole: params.admin.role,
          endpoint: params.endpoint,
          reason: 'NO_ACTIVE_SUPPORT_GRANT',
        },
      });
      throw new AppError(
        403,
        'SUPPORT_GRANT_REQUIRED',
        'Active support access grant with reason is required to inspect tenant data',
      );
    }

    return { grant, businessName: business.name };
  }

  return {
    async getOverview() {
      const [bizRes, userRes, txRes, waRes, aiRes, health] = await Promise.all([
        pool.query<{ status: BusinessStatus; count: string }>(
          `SELECT status, COUNT(*)::text AS count
           FROM public.businesses
           GROUP BY status`,
        ),
        pool.query<{ total: string; disabled: string }>(
          `SELECT
             COUNT(*)::text AS total,
             COUNT(*) FILTER (WHERE disabled_at IS NOT NULL)::text AS disabled
           FROM public.users_profile`,
        ),
        pool.query<{ total: string; last_24h: string }>(
          `SELECT
             COUNT(*)::text AS total,
             COUNT(*) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS last_24h
           FROM public.transactions`,
        ),
        pool.query<{ processing_status: string; count: string }>(
          `SELECT processing_status::text AS processing_status, COUNT(*)::text AS count
           FROM public.whatsapp_messages
           GROUP BY processing_status`,
        ),
        pool.query<{
          total_calls: string;
          failed_calls: string;
          input_tokens: string;
          output_tokens: string;
        }>(
          `SELECT
             COUNT(*)::text AS total_calls,
             COUNT(*) FILTER (WHERE status IN ('validation_failed', 'error'))::text AS failed_calls,
             COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
             COALESCE(SUM(output_tokens), 0)::text AS output_tokens
           FROM public.ai_processing_logs`,
        ),
        checkDb(),
      ]);

      const bizCounts = { total: 0, active: 0, trial: 0, suspended: 0 };
      for (const row of bizRes.rows) {
        const count = Number(row.count);
        bizCounts.total += count;
        if (row.status === 'active') bizCounts.active = count;
        if (row.status === 'trial') bizCounts.trial = count;
        if (row.status === 'suspended') bizCounts.suspended = count;
      }

      const waCounts = { total: 0, received: 0, processing: 0, done: 0, failed: 0 };
      for (const row of waRes.rows) {
        const count = Number(row.count);
        waCounts.total += count;
        if (row.processing_status === 'received') waCounts.received = count;
        if (row.processing_status === 'processing') waCounts.processing = count;
        if (row.processing_status === 'done') waCounts.done = count;
        if (row.processing_status === 'failed') waCounts.failed = count;
      }

      const aiRow = aiRes.rows[0];
      const inputTokens = Number(aiRow?.input_tokens ?? '0');
      const outputTokens = Number(aiRow?.output_tokens ?? '0');

      return {
        businesses: bizCounts,
        users: {
          total: Number(userRes.rows[0]?.total ?? '0'),
          disabled: Number(userRes.rows[0]?.disabled ?? '0'),
        },
        transactions: {
          total: Number(txRes.rows[0]?.total ?? '0'),
          last_24h: Number(txRes.rows[0]?.last_24h ?? '0'),
        },
        whatsapp: waCounts,
        ai: {
          total_calls: Number(aiRow?.total_calls ?? '0'),
          failed_calls: Number(aiRow?.failed_calls ?? '0'),
          total_input_tokens: inputTokens,
          total_output_tokens: outputTokens,
          estimated_cost_usd: estimateGeminiCostUsd(inputTokens, outputTokens),
        },
        health,
      };
    },

    async listTenants(filters: {
      q?: string;
      status?: BusinessStatus;
      business_type?: 'shopkeeper' | 'dairy';
      limit: number;
      offset: number;
    }) {
      const searchPattern = filters.q ? `%${filters.q}%` : null;

      const [countRes, rowsRes] = await Promise.all([
        pool.query<{ total: string }>(
          `SELECT COUNT(DISTINCT b.id)::text AS total
           FROM public.businesses b
           LEFT JOIN public.business_members bm
             ON bm.business_id = b.id AND bm.role = 'owner' AND bm.status = 'active'
           LEFT JOIN public.users_profile u
             ON u.id = bm.user_id
           WHERE ($1::public.business_status IS NULL OR b.status = $1)
             AND ($2::public.business_type IS NULL OR b.business_type = $2)
             AND (
               $3::text IS NULL
               OR b.name ILIKE $3
               OR u.phone_e164 ILIKE $3
             )`,
          [filters.status ?? null, filters.business_type ?? null, searchPattern],
        ),
        pool.query<{
          id: string;
          name: string;
          business_type: string;
          status: BusinessStatus;
          created_at: string;
          owner_name: string | null;
          owner_phone: string | null;
          onboarding_state: string | null;
          customer_count: string;
          transaction_count: string;
          whatsapp_message_count: string;
          ai_tokens_used: string;
        }>(
          `SELECT
             b.id,
             b.name,
             b.business_type::text AS business_type,
             b.status,
             b.created_at::text AS created_at,
             owner_info.owner_name,
             owner_info.owner_phone,
             os.state::text AS onboarding_state,
             COALESCE(c_agg.cnt, 0)::text AS customer_count,
             COALESCE(t_agg.cnt, 0)::text AS transaction_count,
             COALESCE(w_agg.cnt, 0)::text AS whatsapp_message_count,
             COALESCE(a_agg.tokens, 0)::text AS ai_tokens_used
           FROM public.businesses b
           LEFT JOIN LATERAL (
             SELECT u.name AS owner_name, u.phone_e164 AS owner_phone
             FROM public.business_members bm
             INNER JOIN public.users_profile u ON u.id = bm.user_id
             WHERE bm.business_id = b.id AND bm.role = 'owner' AND bm.status = 'active'
             ORDER BY bm.created_at ASC
             LIMIT 1
           ) owner_info ON true
           LEFT JOIN LATERAL (
             SELECT s.state
             FROM public.onboarding_sessions s
             WHERE s.phone_e164 = owner_info.owner_phone
             ORDER BY s.updated_at DESC
             LIMIT 1
           ) os ON true
           LEFT JOIN LATERAL (
             SELECT COUNT(*) AS cnt FROM public.customers c WHERE c.business_id = b.id AND c.archived_at IS NULL
           ) c_agg ON true
           LEFT JOIN LATERAL (
             SELECT COUNT(*) AS cnt FROM public.transactions t WHERE t.business_id = b.id
           ) t_agg ON true
           LEFT JOIN LATERAL (
             SELECT COUNT(*) AS cnt FROM public.whatsapp_messages w WHERE w.business_id = b.id
           ) w_agg ON true
           LEFT JOIN LATERAL (
             SELECT COALESCE(SUM(COALESCE(a.input_tokens, 0) + COALESCE(a.output_tokens, 0)), 0) AS tokens
             FROM public.ai_processing_logs a WHERE a.business_id = b.id
           ) a_agg ON true
           WHERE ($1::public.business_status IS NULL OR b.status = $1)
             AND ($2::public.business_type IS NULL OR b.business_type = $2)
             AND (
               $3::text IS NULL
               OR b.name ILIKE $3
               OR owner_info.owner_phone ILIKE $3
             )
           ORDER BY b.created_at DESC, b.id DESC
           LIMIT $4 OFFSET $5`,
          [
            filters.status ?? null,
            filters.business_type ?? null,
            searchPattern,
            filters.limit,
            filters.offset,
          ],
        ),
      ]);

      return {
        tenants: rowsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          business_type: r.business_type,
          status: r.status,
          created_at: r.created_at,
          owner_name: r.owner_name,
          owner_phone: r.owner_phone,
          onboarding_state: r.onboarding_state ?? 'COMPLETED',
          customer_count: Number(r.customer_count),
          transaction_count: Number(r.transaction_count),
          whatsapp_message_count: Number(r.whatsapp_message_count),
          ai_tokens_used: Number(r.ai_tokens_used),
        })),
        total: Number(countRes.rows[0]?.total ?? '0'),
        limit: filters.limit,
        offset: filters.offset,
      };
    },

    async setTenantStatus(params: {
      businessId: string;
      targetStatus: 'suspended' | 'active';
      actorUserId: string;
      adminId: string;
      reason?: string;
    }) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const existingRes = await client.query<{
          id: string;
          name: string;
          status: BusinessStatus;
        }>(`SELECT id, name, status FROM public.businesses WHERE id = $1 FOR UPDATE`, [
          params.businessId,
        ]);
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Business not found');
        }

        const updatedRes = await client.query<{
          id: string;
          name: string;
          business_type: string;
          status: BusinessStatus;
          created_at: string;
        }>(
          `UPDATE public.businesses
           SET status = $2
           WHERE id = $1
           RETURNING id, name, business_type::text AS business_type, status, created_at::text AS created_at`,
          [params.businessId, params.targetStatus],
        );

        await writeAuditLog(client, {
          businessId: params.businessId,
          actorId: params.actorUserId,
          action:
            params.targetStatus === 'suspended'
              ? 'admin.tenant_suspended'
              : 'admin.tenant_activated',
          resourceType: 'business',
          resourceId: params.businessId,
          metadata: {
            adminId: params.adminId,
            previousStatus: existing.status,
            newStatus: params.targetStatus,
            reason: params.reason ?? null,
          },
        });

        await client.query('COMMIT');
        return { business: updatedRes.rows[0]! };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        client.release();
      }
    },

    async listUsers(filters: { q?: string; limit: number; offset: number }) {
      const searchPattern = filters.q ? `%${filters.q}%` : null;

      const [countRes, rowsRes] = await Promise.all([
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.users_profile u
           WHERE ($1::text IS NULL OR u.phone_e164 ILIKE $1 OR COALESCE(u.name, '') ILIKE $1)`,
          [searchPattern],
        ),
        pool.query<{
          id: string;
          phone_e164: string;
          name: string | null;
          language: string;
          disabled_at: string | null;
          created_at: string;
          business_count: string;
        }>(
          `SELECT
             u.id,
             u.phone_e164,
             u.name,
             u.language,
             u.disabled_at::text AS disabled_at,
             u.created_at::text AS created_at,
             (
               SELECT COUNT(*)
               FROM public.business_members bm
               WHERE bm.user_id = u.id AND bm.status = 'active'
             )::text AS business_count
           FROM public.users_profile u
           WHERE ($1::text IS NULL OR u.phone_e164 ILIKE $1 OR COALESCE(u.name, '') ILIKE $1)
           ORDER BY u.created_at DESC, u.id DESC
           LIMIT $2 OFFSET $3`,
          [searchPattern, filters.limit, filters.offset],
        ),
      ]);

      return {
        users: rowsRes.rows.map((u) => ({
          ...u,
          business_count: Number(u.business_count),
        })),
        total: Number(countRes.rows[0]?.total ?? '0'),
        limit: filters.limit,
        offset: filters.offset,
      };
    },

    async setUserDisabled(params: {
      targetUserId: string;
      disabled: boolean;
      actorUserId: string;
      adminId: string;
      reason: string;
    }) {
      if (params.disabled && params.targetUserId === params.actorUserId) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Admin cannot disable their own account');
      }

      const existingRes = await pool.query<{ id: string; disabled_at: string | null }>(
        `SELECT id, disabled_at::text AS disabled_at FROM public.users_profile WHERE id = $1 LIMIT 1`,
        [params.targetUserId],
      );
      if (!existingRes.rows[0]) {
        throw new AppError(404, 'NOT_FOUND', 'User not found');
      }

      const disabledAt = params.disabled ? nowFn().toISOString() : null;
      const updated = await pool.query<{
        id: string;
        phone_e164: string;
        name: string | null;
        language: string;
        disabled_at: string | null;
        created_at: string;
      }>(
        `UPDATE public.users_profile
         SET disabled_at = $2
         WHERE id = $1
         RETURNING id, phone_e164, name, language, disabled_at::text AS disabled_at, created_at::text AS created_at`,
        [params.targetUserId, disabledAt],
      );

      await supabaseAdmin.auth.admin
        .updateUserById(params.targetUserId, {
          ban_duration: params.disabled ? '876000h' : 'none',
        })
        .catch(() => {
          // Local DB disabled_at guard remains authoritative even if Auth admin ban call fails
        });

      await writeAuditLog(pool, {
        businessId: null,
        actorId: params.actorUserId,
        action: params.disabled ? 'admin.user_disabled' : 'admin.user_enabled',
        resourceType: 'user',
        resourceId: params.targetUserId,
        metadata: {
          adminId: params.adminId,
          reason: params.reason,
        },
      });

      return { user: updated.rows[0]! };
    },

    async getAiMonitoring(filters: {
      status?: 'success' | 'retry_success' | 'validation_failed' | 'error';
      limit: number;
      offset: number;
    }) {
      const [summaryRes, countRes, logsRes] = await Promise.all([
        pool.query<{
          total_calls: string;
          failed_calls: string;
          validation_failed_calls: string;
          input_tokens: string;
          output_tokens: string;
        }>(
          `SELECT
             COUNT(*)::text AS total_calls,
             COUNT(*) FILTER (WHERE status = 'error')::text AS failed_calls,
             COUNT(*) FILTER (WHERE status = 'validation_failed')::text AS validation_failed_calls,
             COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
             COALESCE(SUM(output_tokens), 0)::text AS output_tokens
           FROM public.ai_processing_logs`,
        ),
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.ai_processing_logs
           WHERE ($1::text IS NULL OR status = $1)`,
          [filters.status ?? null],
        ),
        pool.query<{
          id: string;
          business_id: string;
          business_name: string | null;
          intent: string | null;
          model: string;
          input_tokens: number | null;
          output_tokens: number | null;
          status: string;
          latency_ms: number;
          created_at: string;
        }>(
          `SELECT
             a.id,
             a.business_id,
             b.name AS business_name,
             a.intent,
             a.model,
             a.input_tokens,
             a.output_tokens,
             a.status,
             a.latency_ms,
             a.created_at::text AS created_at
           FROM public.ai_processing_logs a
           LEFT JOIN public.businesses b ON b.id = a.business_id
           WHERE ($1::text IS NULL OR a.status = $1)
           ORDER BY a.created_at DESC, a.id DESC
           LIMIT $2 OFFSET $3`,
          [filters.status ?? null, filters.limit, filters.offset],
        ),
      ]);

      const s = summaryRes.rows[0];
      const inputTokens = Number(s?.input_tokens ?? '0');
      const outputTokens = Number(s?.output_tokens ?? '0');

      return {
        summary: {
          total_calls: Number(s?.total_calls ?? '0'),
          failed_calls: Number(s?.failed_calls ?? '0'),
          validation_failed_calls: Number(s?.validation_failed_calls ?? '0'),
          total_input_tokens: inputTokens,
          total_output_tokens: outputTokens,
          estimated_cost_usd: estimateGeminiCostUsd(inputTokens, outputTokens),
        },
        logs: logsRes.rows,
        total: Number(countRes.rows[0]?.total ?? '0'),
        limit: filters.limit,
        offset: filters.offset,
      };
    },

    async getWhatsAppMonitoring(filters: {
      status?: 'received' | 'processing' | 'done' | 'failed';
      q?: string;
      limit: number;
      offset: number;
    }) {
      const searchPattern = filters.q ? `%${filters.q}%` : null;

      const [statsRes, countRes, rowsRes] = await Promise.all([
        pool.query<{ processing_status: string; count: string }>(
          `SELECT processing_status::text AS processing_status, COUNT(*)::text AS count
           FROM public.whatsapp_messages
           GROUP BY processing_status`,
        ),
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.whatsapp_messages w
           WHERE ($1::public.whatsapp_processing_status IS NULL OR w.processing_status = $1)
             AND ($2::text IS NULL OR w.sender_phone ILIKE $2 OR COALESCE(w.error, '') ILIKE $2)`,
          [filters.status ?? null, searchPattern],
        ),
        pool.query<{
          id: string;
          business_id: string | null;
          business_name: string | null;
          sender_phone: string;
          message_id: string;
          message_type: string;
          processing_status: string;
          error: string | null;
          created_at: string;
        }>(
          `SELECT
             w.id,
             w.business_id,
             b.name AS business_name,
             w.sender_phone,
             w.message_id,
             w.message_type,
             w.processing_status::text AS processing_status,
             w.error,
             w.created_at::text AS created_at
           FROM public.whatsapp_messages w
           LEFT JOIN public.businesses b ON b.id = w.business_id
           WHERE ($1::public.whatsapp_processing_status IS NULL OR w.processing_status = $1)
             AND ($2::text IS NULL OR w.sender_phone ILIKE $2 OR COALESCE(w.error, '') ILIKE $2)
           ORDER BY w.created_at DESC, w.id DESC
           LIMIT $3 OFFSET $4`,
          [filters.status ?? null, searchPattern, filters.limit, filters.offset],
        ),
      ]);

      const stats = { total: 0, received: 0, processing: 0, done: 0, failed: 0 };
      for (const r of statsRes.rows) {
        const cnt = Number(r.count);
        stats.total += cnt;
        if (r.processing_status === 'received') stats.received = cnt;
        if (r.processing_status === 'processing') stats.processing = cnt;
        if (r.processing_status === 'done') stats.done = cnt;
        if (r.processing_status === 'failed') stats.failed = cnt;
      }

      return {
        stats,
        messages: rowsRes.rows,
        total: Number(countRes.rows[0]?.total ?? '0'),
        limit: filters.limit,
        offset: filters.offset,
      };
    },

    async listAuditLogs(filters: {
      business_id?: string;
      action?: string;
      resource_type?: string;
      from?: string;
      to?: string;
      limit: number;
      offset: number;
    }) {
      const fromUtc = filters.from ? getIstDayRangeUtc(filters.from).startUtc : null;
      const toUtc = filters.to ? getIstDayRangeUtc(filters.to).endUtc : null;
      const actionPattern = filters.action ? `%${filters.action}%` : null;

      const [countRes, rowsRes] = await Promise.all([
        pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.audit_logs al
           WHERE ($1::uuid IS NULL OR al.business_id = $1)
             AND ($2::text IS NULL OR al.action ILIKE $2)
             AND ($3::text IS NULL OR al.resource_type = $3)
             AND ($4::timestamptz IS NULL OR al.created_at >= $4)
             AND ($5::timestamptz IS NULL OR al.created_at < $5)`,
          [
            filters.business_id ?? null,
            actionPattern,
            filters.resource_type ?? null,
            fromUtc,
            toUtc,
          ],
        ),
        pool.query<{
          id: string;
          business_id: string | null;
          business_name: string | null;
          actor_id: string | null;
          actor_phone: string | null;
          action: string;
          resource_type: string;
          resource_id: string | null;
          metadata: Record<string, unknown>;
          created_at: string;
        }>(
          `SELECT
             al.id,
             al.business_id,
             b.name AS business_name,
             al.actor_id,
             u.phone_e164 AS actor_phone,
             al.action,
             al.resource_type,
             al.resource_id,
             al.metadata,
             al.created_at::text AS created_at
           FROM public.audit_logs al
           LEFT JOIN public.businesses b ON b.id = al.business_id
           LEFT JOIN public.users_profile u ON u.id = al.actor_id
           WHERE ($1::uuid IS NULL OR al.business_id = $1)
             AND ($2::text IS NULL OR al.action ILIKE $2)
             AND ($3::text IS NULL OR al.resource_type = $3)
             AND ($4::timestamptz IS NULL OR al.created_at >= $4)
             AND ($5::timestamptz IS NULL OR al.created_at < $5)
           ORDER BY al.created_at DESC, al.id DESC
           LIMIT $6 OFFSET $7`,
          [
            filters.business_id ?? null,
            actionPattern,
            filters.resource_type ?? null,
            fromUtc,
            toUtc,
            filters.limit,
            filters.offset,
          ],
        ),
      ]);

      return {
        logs: rowsRes.rows,
        total: Number(countRes.rows[0]?.total ?? '0'),
        limit: filters.limit,
        offset: filters.offset,
      };
    },

    async listPlatformAdmins() {
      const res = await pool.query<{
        id: string;
        user_id: string;
        role: 'super_admin' | 'support';
        is_active: boolean;
        created_at: string;
        name: string | null;
        phone_e164: string | null;
      }>(
        `SELECT
           pa.id,
           pa.user_id,
           pa.role,
           pa.is_active,
           pa.created_at::text AS created_at,
           u.name,
           u.phone_e164
         FROM public.platform_admins pa
         LEFT JOIN public.users_profile u ON u.id = pa.user_id
         ORDER BY pa.created_at ASC`,
      );
      return { admins: res.rows };
    },

    async listGrants(admin: PlatformAdminProfile) {
      const res = await pool.query<SupportAccessGrant>(
        `SELECT
           g.id,
           g.admin_id,
           pa.role AS admin_role,
           g.business_id,
           b.name AS business_name,
           g.reason,
           g.granted_by,
           g.expires_at::text AS expires_at,
           g.created_at::text AS created_at
         FROM public.support_access_grants g
         INNER JOIN public.platform_admins pa ON pa.id = g.admin_id
         INNER JOIN public.businesses b ON b.id = g.business_id
         WHERE ($1::boolean OR g.admin_id = $2)
         ORDER BY g.created_at DESC
         LIMIT 100`,
        [admin.role === 'super_admin', admin.id],
      );
      return { grants: res.rows };
    },

    async createGrant(params: {
      grantorAdmin: PlatformAdminProfile;
      actorUserId: string;
      targetAdminId?: string;
      businessId: string;
      reason: string;
      durationMinutes: number;
    }) {
      const targetAdminId = params.targetAdminId ?? params.grantorAdmin.id;

      const [adminRes, bizRes] = await Promise.all([
        pool.query<{ id: string; is_active: boolean }>(
          `SELECT id, is_active FROM public.platform_admins WHERE id = $1 LIMIT 1`,
          [targetAdminId],
        ),
        pool.query<{ id: string; name: string }>(
          `SELECT id, name FROM public.businesses WHERE id = $1 LIMIT 1`,
          [params.businessId],
        ),
      ]);

      if (!adminRes.rows[0] || !adminRes.rows[0].is_active) {
        throw new AppError(404, 'NOT_FOUND', 'Target active platform admin not found');
      }
      if (!bizRes.rows[0]) {
        throw new AppError(404, 'NOT_FOUND', 'Target business not found');
      }

      const now = nowFn();
      const expiresAt = new Date(now.getTime() + params.durationMinutes * 60_000);

      const inserted = await pool.query<SupportAccessGrant>(
        `INSERT INTO public.support_access_grants (
           admin_id,
           business_id,
           reason,
           granted_by,
           expires_at,
           created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING
           id,
           admin_id,
           business_id,
           reason,
           granted_by,
           expires_at::text AS expires_at,
           created_at::text AS created_at`,
        [
          targetAdminId,
          params.businessId,
          params.reason,
          params.grantorAdmin.id,
          expiresAt.toISOString(),
          now.toISOString(),
        ],
      );

      const grant = inserted.rows[0]!;
      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorUserId,
        action: 'admin.support_grant_created',
        resourceType: 'support_access_grant',
        resourceId: grant.id,
        metadata: {
          grantedByAdminId: params.grantorAdmin.id,
          targetAdminId,
          reason: params.reason,
          expiresAt: grant.expires_at,
        },
      });

      return { grant };
    },

    async revokeGrant(params: {
      grantId: string;
      grantorAdmin: PlatformAdminProfile;
      actorUserId: string;
    }) {
      const nowIso = nowFn().toISOString();
      const updated = await pool.query<SupportAccessGrant>(
        `UPDATE public.support_access_grants
         SET expires_at = $2
         WHERE id = $1
         RETURNING
           id,
           admin_id,
           business_id,
           reason,
           granted_by,
           expires_at::text AS expires_at,
           created_at::text AS created_at`,
        [params.grantId, nowIso],
      );

      const grant = updated.rows[0];
      if (!grant) {
        throw new AppError(404, 'NOT_FOUND', 'Support access grant not found');
      }

      await writeAuditLog(pool, {
        businessId: grant.business_id,
        actorId: params.actorUserId,
        action: 'admin.support_grant_revoked',
        resourceType: 'support_access_grant',
        resourceId: grant.id,
        metadata: {
          revokedByAdminId: params.grantorAdmin.id,
        },
      });

      return { grant };
    },

    async inspectTenantCustomers(params: {
      admin: PlatformAdminProfile;
      actorUserId: string;
      businessId: string;
      q?: string;
      limit: number;
      offset: number;
    }) {
      const { grant, businessName } = await assertActiveGrantOrLogDenial({
        admin: params.admin,
        actorUserId: params.actorUserId,
        businessId: params.businessId,
        endpoint: `/api/admin/tenants/${params.businessId}/customers`,
      });

      const result = await customerService.searchPaginated(params.businessId, {
        q: params.q,
        includeArchived: true,
        limit: params.limit,
        offset: params.offset,
      });

      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorUserId,
        action: 'admin.private_data_accessed',
        resourceType: 'customer_list',
        resourceId: grant.id,
        metadata: {
          adminId: params.admin.id,
          adminRole: params.admin.role,
          grantId: grant.id,
          grantReason: grant.reason,
          count: result.customers.length,
        },
      });

      return {
        business_name: businessName,
        grant,
        ...result,
      };
    },

    async inspectTenantLedger(params: {
      admin: PlatformAdminProfile;
      actorUserId: string;
      businessId: string;
      customerId?: string;
      limit: number;
      offset: number;
    }) {
      const { grant, businessName } = await assertActiveGrantOrLogDenial({
        admin: params.admin,
        actorUserId: params.actorUserId,
        businessId: params.businessId,
        endpoint: `/api/admin/tenants/${params.businessId}/ledger`,
      });

      const [transactionsResult, statement] = await Promise.all([
        ledgerService.listTransactionsPaginated(params.businessId, {
          customerId: params.customerId,
          limit: params.limit,
          offset: params.offset,
        }),
        params.customerId
          ? ledgerService.getStatement(params.businessId, params.customerId)
          : Promise.resolve(null),
      ]);

      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorUserId,
        action: 'admin.private_data_accessed',
        resourceType: 'customer_ledger',
        resourceId: grant.id,
        metadata: {
          adminId: params.admin.id,
          adminRole: params.admin.role,
          grantId: grant.id,
          grantReason: grant.reason,
          customerId: params.customerId ?? null,
        },
      });

      return {
        business_name: businessName,
        grant,
        ...transactionsResult,
        statement,
      };
    },
  };
}
