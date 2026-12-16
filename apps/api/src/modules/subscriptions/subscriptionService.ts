import {
  PlanLimitsSchema,
  type BusinessRole,
  type Plan,
  type PlanLimits,
  type SubscriptionRecord,
  type SubscriptionStatus,
  type UsageCounterRecord,
} from '@hisabai/shared';
import type { Logger } from '../../lib/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike, type DbQueryable } from '../../services/auditLog.js';
import type { BillingProvider } from '../billing/types.js';
import { getIstMonthString } from '../khata/normalize.js';

export interface SubscriptionServiceDeps {
  pool: DbPoolLike;
  billingProvider: BillingProvider;
  demoCheckoutEnabled?: boolean;
  logger?: Logger;
  now?: () => Date;
}

export type EntitlementAction =
  { kind: 'read' } | { kind: 'write' } | { kind: 'create_customer' } | { kind: 'invite_staff' };

export interface EntitlementDecision {
  allowed: boolean;
  expired: boolean;
  reason?: 'SUBSCRIPTION_EXPIRED' | 'CUSTOMER_LIMIT_REACHED' | 'STAFF_LIMIT_REACHED';
  message?: string;
  subscription: SubscriptionRecord;
  usage: UsageCounterRecord;
}

export interface QuotaResult {
  allowed: boolean;
  blocked100: boolean;
  warning80Triggered: boolean;
  current: number;
  limit: number;
}

interface RawSubJoinRow {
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
  limits: unknown;
}

const DEFAULT_FALLBACK_LIMITS: PlanLimits = {
  messages_per_month: 250,
  customers: 50,
  staff: 2,
  ai_requests: 200,
};

export async function ensureDefaultTrialSubscription(
  executor: DbQueryable,
  businessId: string,
  now: Date = new Date(),
): Promise<void> {
  const trialEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  await executor.query(
    `INSERT INTO public.subscriptions (
       business_id,
       plan_id,
       status,
       started_at,
       expires_at,
       trial_ends_at,
       provider
     )
     VALUES ($1, 'trial', 'trialing', $2, $3, $3, 'stub')
     ON CONFLICT (business_id) DO NOTHING`,
    [businessId, now.toISOString(), trialEnd],
  );
}

export function createSubscriptionService(deps: SubscriptionServiceDeps) {
  const { pool, billingProvider, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  function evaluateExpired(
    row: {
      status: SubscriptionStatus;
      expires_at: string;
      trial_ends_at: string | null;
    },
    now: Date,
  ): boolean {
    if (row.status === 'expired' || row.status === 'cancelled' || row.status === 'past_due') {
      return true;
    }
    const expiresMs = new Date(row.expires_at).getTime();
    if (!Number.isNaN(expiresMs) && expiresMs <= now.getTime()) {
      return true;
    }
    if (row.status === 'trialing' && row.trial_ends_at) {
      const trialMs = new Date(row.trial_ends_at).getTime();
      if (!Number.isNaN(trialMs) && trialMs <= now.getTime()) {
        return true;
      }
    }
    return false;
  }

  async function listPlans(): Promise<Plan[]> {
    const res = await pool.query<{
      id: string;
      name: string;
      price_inr: string;
      billing_cycle_days: number;
      limits: unknown;
      is_active: boolean;
    }>(
      `SELECT id, name, price_inr::numeric(10,2)::text AS price_inr, billing_cycle_days, limits, is_active
       FROM public.plans
       WHERE is_active = true
       ORDER BY price_inr ASC, id ASC`,
    );

    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      price_inr: r.price_inr,
      billing_cycle_days: r.billing_cycle_days,
      limits: PlanLimitsSchema.parse(r.limits),
      is_active: r.is_active,
    }));
  }

  async function getSubscriptionAndUsage(
    businessId: string,
    executor: DbQueryable = pool,
  ): Promise<{ subscription: SubscriptionRecord; usage: UsageCounterRecord }> {
    const now = nowFn();
    const month = getIstMonthString(now);

    const [subRes, usageRes] = await Promise.all([
      executor.query<RawSubJoinRow>(
        `SELECT
           s.id,
           s.business_id,
           s.plan_id,
           p.name AS plan_name,
           s.status,
           s.started_at::text AS started_at,
           s.expires_at::text AS expires_at,
           s.trial_ends_at::text AS trial_ends_at,
           s.provider,
           s.provider_subscription_id,
           p.limits
         FROM public.subscriptions s
         INNER JOIN public.plans p ON p.id = s.plan_id
         WHERE s.business_id = $1
         LIMIT 1`,
        [businessId],
      ),
      executor.query<UsageCounterRecord>(
        `SELECT
           business_id,
           period_month,
           whatsapp_messages_count,
           ai_requests_count,
           warned_wa_80,
           warned_ai_80
         FROM public.usage_counters
         WHERE business_id = $1
           AND period_month = $2
         LIMIT 1`,
        [businessId, month],
      ),
    ]);

    const row = subRes.rows[0];
    let subscription: SubscriptionRecord;

    if (row) {
      const limits = PlanLimitsSchema.parse(row.limits);
      const isExpired = evaluateExpired(row, now);
      subscription = {
        id: row.id,
        business_id: row.business_id,
        plan_id: row.plan_id,
        plan_name: row.plan_name,
        status: isExpired && row.status !== 'cancelled' ? 'expired' : row.status,
        started_at: row.started_at,
        expires_at: row.expires_at,
        trial_ends_at: row.trial_ends_at,
        provider: row.provider,
        provider_subscription_id: row.provider_subscription_id,
        limits,
        is_expired: isExpired,
      };
    } else {
      const trialPlanRes = await executor.query<{ id: string; name: string; limits: unknown }>(
        `SELECT id, name, limits FROM public.plans WHERE id = 'trial' LIMIT 1`,
      );
      const trialLimits = trialPlanRes.rows[0]
        ? PlanLimitsSchema.parse(trialPlanRes.rows[0].limits)
        : DEFAULT_FALLBACK_LIMITS;
      const defaultExp = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
      subscription = {
        id: businessId,
        business_id: businessId,
        plan_id: trialPlanRes.rows[0]?.id ?? 'trial',
        plan_name: trialPlanRes.rows[0]?.name ?? 'Free Trial (14 Days)',
        status: 'trialing',
        started_at: now.toISOString(),
        expires_at: defaultExp,
        trial_ends_at: defaultExp,
        provider: 'stub',
        provider_subscription_id: null,
        limits: trialLimits,
        is_expired: false,
      };
    }

    const usage: UsageCounterRecord = usageRes.rows[0] ?? {
      business_id: businessId,
      period_month: month,
      whatsapp_messages_count: 0,
      ai_requests_count: 0,
      warned_wa_80: false,
      warned_ai_80: false,
    };

    return { subscription, usage };
  }

  async function checkEntitlement(
    businessId: string,
    action: EntitlementAction,
  ): Promise<EntitlementDecision> {
    const { subscription, usage } = await getSubscriptionAndUsage(businessId);

    if (subscription.is_expired) {
      if (action.kind === 'read') {
        return {
          allowed: true,
          expired: true,
          subscription,
          usage,
        };
      }
      return {
        allowed: false,
        expired: true,
        reason: 'SUBSCRIPTION_EXPIRED',
        message:
          'Your HisabAI plan/trial has expired. Balance reads remain enabled; please renew your subscription to record new entries.',
        subscription,
        usage,
      };
    }

    if (action.kind === 'create_customer') {
      const custCountRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.customers
         WHERE business_id = $1 AND archived_at IS NULL`,
        [businessId],
      );
      const currentCustomers = custCountRes.rows[0]?.cnt ?? 0;
      if (currentCustomers >= subscription.limits.customers) {
        return {
          allowed: false,
          expired: false,
          reason: 'CUSTOMER_LIMIT_REACHED',
          message: `Plan customer limit reached (${subscription.limits.customers}). Upgrade your plan to add more customers.`,
          subscription,
          usage,
        };
      }
    }

    if (action.kind === 'invite_staff') {
      const staffCountRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.business_members
         WHERE business_id = $1 AND status = 'active'`,
        [businessId],
      );
      const currentStaff = staffCountRes.rows[0]?.cnt ?? 0;
      if (currentStaff >= subscription.limits.staff) {
        return {
          allowed: false,
          expired: false,
          reason: 'STAFF_LIMIT_REACHED',
          message: `Plan staff limit reached (${subscription.limits.staff}). Upgrade your plan to add more members.`,
          subscription,
          usage,
        };
      }
    }

    return {
      allowed: true,
      expired: false,
      subscription,
      usage,
    };
  }

  async function consumeQuota(
    businessId: string,
    metric: 'whatsapp_messages' | 'ai_requests',
  ): Promise<QuotaResult> {
    const now = nowFn();
    const month = getIstMonthString(now);
    const nowIso = now.toISOString();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const { subscription } = await getSubscriptionAndUsage(businessId, client);
      const limit =
        metric === 'whatsapp_messages'
          ? subscription.limits.messages_per_month
          : subscription.limits.ai_requests;

      await client.query(
        `INSERT INTO public.usage_counters (business_id, period_month, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (business_id, period_month) DO NOTHING`,
        [businessId, month, nowIso],
      );

      const lockRes = await client.query<UsageCounterRecord>(
        `SELECT
           business_id,
           period_month,
           whatsapp_messages_count,
           ai_requests_count,
           warned_wa_80,
           warned_ai_80
         FROM public.usage_counters
         WHERE business_id = $1 AND period_month = $2
         FOR UPDATE`,
        [businessId, month],
      );

      const row = lockRes.rows[0]!;
      const current =
        metric === 'whatsapp_messages' ? row.whatsapp_messages_count : row.ai_requests_count;
      const alreadyWarned80 = metric === 'whatsapp_messages' ? row.warned_wa_80 : row.warned_ai_80;

      if (current >= limit) {
        await client.query('COMMIT');
        return {
          allowed: false,
          blocked100: true,
          warning80Triggered: false,
          current,
          limit,
        };
      }

      const nextCount = current + 1;
      const threshold80 = Math.max(1, Math.ceil(limit * 0.8));
      const warning80Triggered = !alreadyWarned80 && nextCount >= threshold80 && nextCount < limit;

      if (metric === 'whatsapp_messages') {
        await client.query(
          `UPDATE public.usage_counters
           SET whatsapp_messages_count = $3,
               warned_wa_80 = warned_wa_80 OR $4,
               updated_at = $5
           WHERE business_id = $1 AND period_month = $2`,
          [businessId, month, nextCount, warning80Triggered, nowIso],
        );
      } else {
        await client.query(
          `UPDATE public.usage_counters
           SET ai_requests_count = $3,
               warned_ai_80 = warned_ai_80 OR $4,
               updated_at = $5
           WHERE business_id = $1 AND period_month = $2`,
          [businessId, month, nextCount, warning80Triggered, nowIso],
        );
      }

      await client.query('COMMIT');
      return {
        allowed: true,
        blocked100: false,
        warning80Triggered,
        current: nextCount,
        limit,
      };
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
  }

  async function checkoutAndUpgrade(params: {
    businessId: string;
    actorId: string;
    role: BusinessRole;
    planId: string;
    activateImmediately?: boolean;
  }) {
    if (params.role !== 'owner' && params.role !== 'manager') {
      throw new AppError(403, 'FORBIDDEN', 'Only owner or manager can change subscription plans');
    }

    if (deps.demoCheckoutEnabled === false) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Subscription checkout is unavailable');
    }

    const planRes = await pool.query<{
      id: string;
      name: string;
      price_inr: string;
      billing_cycle_days: number;
    }>(
      `SELECT id, name, price_inr::numeric(10,2)::text AS price_inr, billing_cycle_days
       FROM public.plans
       WHERE id = $1 AND is_active = true
       LIMIT 1`,
      [params.planId],
    );
    const plan = planRes.rows[0];
    if (!plan) {
      throw new AppError(404, 'NOT_FOUND', 'Subscription plan not found');
    }

    const checkout = await billingProvider.createCheckoutSession({
      businessId: params.businessId,
      planId: plan.id,
      planName: plan.name,
      priceInr: plan.price_inr,
      billingCycleDays: plan.billing_cycle_days,
    });

    if (params.activateImmediately !== false && checkout.status === 'active') {
      const now = nowFn();
      const expiresAt = new Date(
        now.getTime() + plan.billing_cycle_days * 24 * 60 * 60 * 1000,
      ).toISOString();

      await pool.query(
        `INSERT INTO public.subscriptions (
           business_id,
           plan_id,
           status,
           started_at,
           expires_at,
           trial_ends_at,
           provider,
           provider_subscription_id,
           expiry_notified_at,
           updated_at
         )
         VALUES ($1, $2, 'active', $3, $4, NULL, $5, $6, NULL, $3)
         ON CONFLICT (business_id) DO UPDATE
         SET
           plan_id = EXCLUDED.plan_id,
           status = 'active',
           started_at = EXCLUDED.started_at,
           expires_at = EXCLUDED.expires_at,
           provider = EXCLUDED.provider,
           provider_subscription_id = EXCLUDED.provider_subscription_id,
           expiry_notified_at = NULL,
           updated_at = EXCLUDED.updated_at`,
        [
          params.businessId,
          plan.id,
          now.toISOString(),
          expiresAt,
          checkout.provider,
          checkout.providerSubscriptionId,
        ],
      );

      await writeAuditLog(pool, {
        businessId: params.businessId,
        actorId: params.actorId,
        action: 'subscription.upgraded',
        resourceType: 'subscription',
        resourceId: params.businessId,
        metadata: {
          plan_id: plan.id,
          provider: checkout.provider,
          provider_subscription_id: checkout.providerSubscriptionId,
        },
      });
    }

    const current = await getSubscriptionAndUsage(params.businessId);
    return { checkout, ...current };
  }

  async function runExpiryNotifications(params: {
    sendWhatsAppText: (phoneE164: string, body: string) => Promise<void>;
  }): Promise<{ checked: number; expiredMarked: number; notified: number }> {
    const now = nowFn();
    const nowIso = now.toISOString();
    const horizonIso = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();

    const rowsRes = await pool.query<{
      subscription_id: string;
      business_id: string;
      business_name: string;
      plan_name: string;
      status: SubscriptionStatus;
      expires_at: string;
      owner_phone: string | null;
    }>(
      `SELECT
         s.id AS subscription_id,
         s.business_id,
         b.name AS business_name,
         p.name AS plan_name,
         s.status,
         s.expires_at::text AS expires_at,
         u.phone_e164 AS owner_phone
       FROM public.subscriptions s
       INNER JOIN public.businesses b ON b.id = s.business_id
       INNER JOIN public.plans p ON p.id = s.plan_id
       LEFT JOIN LATERAL (
         SELECT u2.phone_e164
         FROM public.business_members bm
         INNER JOIN public.users_profile u2 ON u2.id = bm.user_id
         WHERE bm.business_id = s.business_id
           AND bm.status = 'active'
           AND bm.role = 'owner'
         ORDER BY bm.created_at ASC
         LIMIT 1
       ) u ON true
       WHERE s.status IN ('trialing', 'active', 'expired')
         AND s.expires_at <= $1::timestamptz
         AND (
           s.expiry_notified_at IS NULL
           OR s.expiry_notified_at <= ($2::timestamptz - interval '24 hours')
         )`,
      [horizonIso, nowIso],
    );

    let expiredMarked = 0;
    let notified = 0;

    for (const row of rowsRes.rows) {
      const isAlreadyExpired = new Date(row.expires_at).getTime() <= now.getTime();
      if (isAlreadyExpired && row.status !== 'expired') {
        await pool.query(
          `UPDATE public.subscriptions
           SET status = 'expired', updated_at = $2
           WHERE id = $1`,
          [row.subscription_id, nowIso],
        );
        expiredMarked += 1;
      }

      if (row.owner_phone) {
        const message = isAlreadyExpired
          ? `*${row.business_name}*: Aapka HisabAI ${row.plan_name} expire ho chuka hai. Purana balance aap dekh sakte hain, lekin nayi entry ke liye kripya dashboard par plan renew karein.`
          : `*${row.business_name}*: Aapka HisabAI ${row.plan_name} jald expire hone wala hai (${row.expires_at.slice(0, 10)}). Bina rukawat seva ke liye samay par renew karein.`;
        try {
          await params.sendWhatsAppText(row.owner_phone, message);
          await pool.query(
            `UPDATE public.subscriptions
             SET expiry_notified_at = $2, updated_at = $2
             WHERE id = $1`,
            [row.subscription_id, nowIso],
          );
          notified += 1;
        } catch (err) {
          logger?.warn(
            { err, businessId: row.business_id },
            'Failed sending subscription expiry notification',
          );
        }
      }
    }

    return {
      checked: rowsRes.rows.length,
      expiredMarked,
      notified,
    };
  }

  return {
    listPlans,
    getSubscriptionAndUsage,
    checkEntitlement,
    consumeQuota,
    checkoutAndUpgrade,
    runExpiryNotifications,
  };
}
